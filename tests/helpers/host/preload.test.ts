// The preload is what refuses a run that skipped the launcher or got a broken one: a bare `bun test`, a temp
// directory outside the scratch HOME, a tier the launcher did not name, a harness within the unit tier's reach.
// Every real run passes all four, so only a run arranged to trip each shows the refusal still fires and says why.
// It is also what names a child still there as its case's cap nears, which only a case arranged to outlive a short
// cap shows: the line stands before bun's report of the timeout, and a child that exited gets none.
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runCollectedSync } from "../../../src/sandbox/process/util.ts";
import { isRunning } from "../../../src/shared/temp.ts";
import { CHILD_LINE, PROCFS, procState, SHIPPED_RUNTIME } from "./child.ts";
import { CAP_SCALE, CLI_CAP, SCALE_VARIABLE } from "./constants.ts";
import { pathWith } from "./env.ts";

setDefaultTimeout(CLI_CAP);

// The preload under test.
const PRELOAD = resolve(import.meta.dir, "preload.ts");

// The cap module a held run's file sets its cap from.
const CONSTANTS = resolve(import.meta.dir, "constants.ts");

// The harness the reach case plants on PATH.
const PLANTED_HARNESS = "codex";

// What the planted harness prints: the version line codex's `binary` parses.
const PLANTED_SCRIPT = "#!/bin/sh\necho codex-cli 0.0.0\n";

// The scale a held run's caps shrink under, a tenth of this run's, so its one case times out well inside this file's cap.
const HELD_SCALE = String(CAP_SCALE / 10);

// A node child that exits at once.
const EXITING = "";

// The case of a held run that outlives the cap, as bun spells its name under the file the run plants.
const HELD_CASE = "held past the cap";

// The case of a held run beside the held one, under a longer cap, whose child it ends in time.
const LONGER_CASE = "under a longer cap beside it";

// The word a holder spawned through node's child_process ends its command with.
const DIRECT_ROUTE = "node:child_process";

// The word a holder spawned through Bun.spawn ends its command with.
const BUN_ROUTE = "Bun.spawn";

// A holder's line whole: its pid, a live state with the kernel function it waits in where /proc names one, the held
// case, and its command ending in its route's word.
const HELD_LINE = new RegExp(
  [
    `^${CHILD_LINE} pid (\\d+) [RSD](?: \\([\\w.]+\\))? after \\d+\\.\\d s, under `,
    `"tests/planted[.]test[.]ts > ${HELD_CASE}", command ${SHIPPED_RUNTIME} -e setTimeout\\(\\(\\) => \\{\\}, \\d+\\) `,
    `(${RegExp.escape(DIRECT_ROUTE)}|${RegExp.escape(BUN_ROUTE)})$`,
  ].join(""),
);

// The word the pause between two readings of an unreaped child waits on, which nothing notifies.
const SLEEPER = new Int32Array(new SharedArrayBuffer(4));

// The pause between two readings of an unreaped child.
const POLL_MS = 10;

// The file of a held run: a case holding two children past its cap beside two that exit, and a longer-capped case.
const HELD_TEST = `import { setDefaultTimeout, test } from "bun:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { CHILD_CAP } from ${JSON.stringify(CONSTANTS)};

setDefaultTimeout(CHILD_CAP);

// A holder's timer runs twice the cap, so it ends on its own at any scale.
const HOLDING = \`setTimeout(() => {}, \${2 * CHILD_CAP})\`;

// One holder per spawn route, its route's word last on its command; a direct holder inherits no stderr, so the
// run's end never waits on it.
test.concurrent(${JSON.stringify(HELD_CASE)}, async () => {
  spawn(${JSON.stringify(SHIPPED_RUNTIME)}, ["-e", HOLDING, ${JSON.stringify(DIRECT_ROUTE)}]);
  Bun.spawn([${JSON.stringify(SHIPPED_RUNTIME)}, "-e", HOLDING, ${JSON.stringify(BUN_ROUTE)}], { stderr: "ignore" });
  await once(spawn(${JSON.stringify(SHIPPED_RUNTIME)}, ["-e", ${JSON.stringify(EXITING)}]), "exit");
  await Bun.spawn([${JSON.stringify(SHIPPED_RUNTIME)}, "-e", ${JSON.stringify(EXITING)}]).exited;
  await new Promise(() => {});
});

test.concurrent(${JSON.stringify(LONGER_CASE)}, async () => {
  const child = Bun.spawn([${JSON.stringify(SHIPPED_RUNTIME)}, "-e", HOLDING], { stderr: "ignore" });
  await Bun.sleep(CHILD_CAP);
  child.kill();
  await child.exited;
}, 3 * CHILD_CAP);
`;

type Env = Readonly<Record<string, string | undefined>>;

// What a bare run under the preload ends with: its exit code, its stderr, and whether its one test's body ran.
interface BareRun {
  readonly code: number;
  readonly stderr: string;
  readonly ran: boolean;
}

// After Env, whose shape its type names: each refusal as the variables that trip it, laid over a sound
// environment, and the words it must say.
const REFUSALS: readonly [string, (root: string) => Env, (root: string) => string][] = [
  [
    "a run without the launcher's mark",
    () => ({ VERBATIM_TEST_LAUNCHER: undefined }),
    () => "tests run only through `bun run test`",
  ],
  [
    "a temp directory outside HOME",
    (root) => ({ TMPDIR: root, TMP: root, TEMP: root }),
    () => "must point the temp directory inside HOME",
  ],
  [
    "a tier the launcher did not name",
    () => ({ VERBATIM_TEST_TIER: "nope" }),
    () => "must name the tier as unit or release",
  ],
  [
    "a harness within the unit tier's reach",
    (root) => ({ PATH: pathWith(join(root, "bin")) }),
    (root) => `the unit tier can reach ${PLANTED_HARNESS}: ${join(root, "bin", PLANTED_HARNESS)}`,
  ],
];

// The one test a bare run holds: it leaves a marker where it ran, so a refusal shows as the marker's absence.
function markingTest(marker: string): string {
  return `import { test } from "bun:test";
import { writeFileSync } from "node:fs";

test("marks that it ran", () => {
  writeFileSync(${JSON.stringify(marker)}, "ran\\n");
});
`;
}

// HOME under the root with the temp directory inside it, the unit tier, the mark, and this run's own PATH, which
// the launcher confined already.
function soundEnv(root: string): Env {
  const home = join(root, "home");
  const tmp = join(home, "tmp");
  mkdirSync(tmp, { recursive: true });

  return {
    ...process.env,
    HOME: home,
    TMPDIR: tmp,
    TMP: tmp,
    TEMP: tmp,
    VERBATIM_TEST_LAUNCHER: "1",
    VERBATIM_TEST_TIER: "unit",
  };
}

// The empty bunfig.toml in the child's cwd is the one bun reads, whatever its search of the ancestors, so the only
// preload is the command line's. The file under test is the marking one unless `source` names another.
function bareRun(root: string, overrides: Env, source = markingTest): BareRun {
  const work = join(root, "work");
  const marker = join(root, "ran");
  mkdirSync(join(work, "tests"), { recursive: true });
  writeFileSync(join(work, "bunfig.toml"), "");
  writeFileSync(join(work, "tests", "planted.test.ts"), source(marker));
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin", PLANTED_HARNESS), PLANTED_SCRIPT, { mode: 0o755 });

  const run = runCollectedSync([process.execPath, "test", "--preload", PRELOAD], {
    cwd: work,
    env: { ...soundEnv(root), ...overrides },
  });

  return { code: run.code, stderr: run.stderr, ran: existsSync(marker) };
}

test.each(REFUSALS)("the preload refuses %s, says why, and runs no test", (_name, trip, says) => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-preload-test-"));
  const run = bareRun(root.path, trip(root.path));

  expect({ failed: run.code !== 0, ran: run.ran }).toEqual({ failed: true, ran: false });
  expect(run.stderr).toContain(says(root.path));
});

test("a run shaped as the launcher shapes it passes the preload and runs its test", () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-preload-test-"));
  const run = bareRun(root.path, {});

  expect({ code: run.code, ran: run.ran }).toEqual({ code: 0, ran: true });
});

test.skipIf(!PROCFS)(
  "a child still there as its case's cap nears is named on stderr with its state before the timeout, one line per spawn route; one that exited, or one under a concurrent case with a longer cap, is not",
  () => {
    using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-preload-test-"));
    const run = bareRun(root.path, { [SCALE_VARIABLE]: HELD_SCALE }, () => HELD_TEST);
    const lines = run.stderr.split("\n").filter((line) => line.startsWith(CHILD_LINE));
    // bun 1.5.0 kills a timed-out plain case's children at the file's end, a concurrent case's not (measured); the
    // named holders are ended here by pid.
    for (const line of lines) {
      const pid = Number(/ pid (\d+) /.exec(line)?.[1]);
      if (isRunning(pid)) process.kill(pid);
    }

    expect(run.code).toBe(1);
    expect(Bun.stripANSI(run.stderr)).toMatch(/\n 1 pass\n/);
    // One line per route, each its own holder; a line off the shape stands as itself in both places.
    const holders = lines
      .map((line) => {
        const [pid = line, route = line] = HELD_LINE.exec(line)?.slice(1) ?? [];

        return { pid, route };
      })
      .toSorted((a, b) => a.route.localeCompare(b.route));
    expect(holders.map(({ route }) => route)).toEqual([BUN_ROUTE, DIRECT_ROUTE]);
    expect(holders[0]?.pid).not.toBe(holders[1]?.pid);
    expect(run.stderr.lastIndexOf(CHILD_LINE)).toBeLessThan(run.stderr.indexOf("timed out after"));
  },
);

test.skipIf(!PROCFS)(
  "a child exited before the runner reaped it reads Z with its exit code, the shape a lost exit notification leaves, and reaped it reads gone",
  async () => {
    const child = Bun.spawn([SHIPPED_RUNTIME, "-e", "process.exit(3)"], {
      stdout: "ignore",
      stderr: "ignore",
    });
    // The loop is held between readings, so the runner reaps nothing: the first reading past a live state is the
    // zombie's.
    const bound = Date.now() + CLI_CAP;
    let state = procState(child.pid);
    while (/^[RSD]\b/.test(state) && Date.now() < bound) {
      Atomics.wait(SLEEPER, 0, 0, POLL_MS);
      state = procState(child.pid);
    }

    expect(state).toBe("Z (exit 3)");
    await child.exited;
    expect(procState(child.pid)).toBe("gone from /proc (exited and reaped)");
  },
);
