// The build job's driver step is this script, so what it proves must hold on a checkout: the built driver runs one
// example turn under the node on PATH, and the verdict is read from the result and the recorder's log, so the
// incident it closes, a call numbered null behind exit 0, fails by name, as do a stopped turn, a driver that
// exits non-zero after a turn it called ran, and a directory with no driver. Nothing is left in TMPDIR either way.
import { aroundAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { EXAMPLE_SCRIPT } from "../../../src/harnesses/example/harness/records.ts";
import { runCollected, SANDBOX_SCRIPTS } from "../../../src/sandbox/process/util.ts";
import { tmpdirScope } from "../../helpers/host/env.ts";
import { buildPackage, PACKAGE_BUILD_CAP } from "../../helpers/repo/build.ts";

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const SCRIPT = join(REPO_ROOT, "scripts", "run_driver.ts");
const FAILING_SCRIPT = "process.exit(2);\n";

// How a dist that builds nothing falls short, under a scratch root, and the failure the script names for it.
const SHORTFALLS: readonly [name: string, distOf: (scratch: string) => string, failure: RegExp][] =
  [
    [
      "an empty directory with no driver in it",
      (scratch) => scratch,
      /the driver wrote no result \(exit 1\)/,
    ],
    [
      "a driver whose recorder numbered its call null behind exit 0, the incident",
      (scratch) => fakedPackage(scratch, fakeDriver(null, 0)),
      /the recorder numbered the calls \[null\]; one call at 1 was expected/,
    ],
    [
      "a driver that exits 2 after a turn it called ran",
      (scratch) => fakedPackage(scratch, fakeDriver(1, 2)),
      /the driver exited 2 after a turn it called ran/,
    ],
  ];

// A driver in the shipped one's place that writes a result calling the turn ran, one log line numbered `serial`,
// and exits `code`: what the step once passed on.
function fakeDriver(serial: number | null, code: number): string {
  const line = JSON.stringify(`${JSON.stringify({ serial })}\n`);

  return `import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [inputPath, resultPath] = process.argv.slice(2);
const input = JSON.parse(readFileSync(inputPath, "utf8"));
const log = join(input.logDirectory, "requests.jsonl");
mkdirSync(input.logDirectory, { recursive: true });
writeFileSync(log, ${line});
const recorder = { url: "http://127.0.0.1:1", log };
writeFileSync(resultPath, JSON.stringify({ outcome: "ran", os: "linux 0", recorder, slots: { values: {} } }) + "\\n");
process.exit(${code});
`;
}

// The package built at `dist` copied under `root`, package.json included, with its example script replaced by one
// that exits 2, so the driver's result says stopped.
function brokenPackage(dist: string, root: string): string {
  cpSync(dirname(dist), root, { recursive: true });
  const broken = join(root, "dist");
  writeFileSync(join(broken, `${EXAMPLE_SCRIPT}.js`), FAILING_SCRIPT);

  return broken;
}

// A dist holding the fake driver alone, beside a package.json naming the module type as the built one does.
function fakedPackage(root: string, driver: string): string {
  const dist = join(root, "dist");
  const path = join(dist, `${SANDBOX_SCRIPTS.inside}.js`);
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "faked", type: "module" }));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, driver);

  return dist;
}

async function run(dist: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return runCollected([process.execPath, SCRIPT, dist], { cwd: REPO_ROOT, env: process.env });
}

// The script on a dist that falls short: it exits 1 naming the failure, and leaves nothing in TMPDIR.
async function expectShortfall(
  distOf: (scratch: string) => string,
  failure: RegExp,
): Promise<void> {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-run-driver-test-"));
  const dist = distOf(scratch.path);
  using scope = tmpdirScope("verbatim-run-driver-tmp-");

  const outcome = await run(dist);

  expect(outcome.code).toBe(1);
  expect(outcome.stderr).toMatch(failure);
  expect(scope.leftovers()).toEqual([]);
}

// The two tests that run the built package share one build, under a root that goes with the block, a failed build
// included; a run of the shortfalls alone builds nothing.
describe("the built package", () => {
  let dist: string;

  aroundAll(async (runSuite) => {
    using built = mkdtempDisposableSync(join(tmpdir(), "verbatim-run-driver-build-"));
    dist = await buildPackage(built.path, "0.0.0");
    await runSuite();
  }, PACKAGE_BUILD_CAP);

  test(
    "the built driver runs one example turn under node, its call numbered first, with nothing left in TMPDIR",
    async () => {
      using scope = tmpdirScope("verbatim-run-driver-tmp-");

      const outcome = await run(dist);

      expect(outcome.code).toBe(0);
      expect(scope.leftovers()).toEqual([]);
    },
    PACKAGE_BUILD_CAP,
  );

  test(
    "a built example script that exits 2 fails by name, with nothing left in TMPDIR",
    () =>
      expectShortfall(
        (scratch) => brokenPackage(dist, scratch),
        /the turn stopped: the example script exited 2/,
      ),
    PACKAGE_BUILD_CAP,
  );
});

test.each(SHORTFALLS)("%s fails by name, with nothing left in TMPDIR", (_name, distOf, failure) =>
  expectShortfall(distOf, failure),
);
