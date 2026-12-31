// The preload is what refuses a run that skipped the launcher or got a broken one: a bare `bun test`, a temp
// directory outside the scratch HOME, a tier the launcher did not name, a harness within the unit tier's reach.
// Every real run passes all four, so only a run arranged to trip each shows the refusal still fires and says why.
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runCollectedSync } from "../../../src/sandbox/process/util.ts";
import { CLI_CAP } from "./constants.ts";
import { pathWith } from "./env.ts";

setDefaultTimeout(CLI_CAP);

// The preload under test.
const PRELOAD = resolve(import.meta.dir, "preload.ts");

// The harness the reach case plants on PATH.
const PLANTED_HARNESS = "codex";

// What the planted harness prints: the version line codex's `binary` parses.
const PLANTED_SCRIPT = "#!/bin/sh\necho codex-cli 0.0.0\n";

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
// preload is the command line's.
function bareRun(root: string, overrides: Env): BareRun {
  const work = join(root, "work");
  const marker = join(root, "ran");
  mkdirSync(join(work, "tests"), { recursive: true });
  writeFileSync(join(work, "bunfig.toml"), "");
  writeFileSync(join(work, "tests", "marks.test.ts"), markingTest(marker));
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
