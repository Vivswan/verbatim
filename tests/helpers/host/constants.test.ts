// VERBATIM_TEST_CAP_SCALE reaches every cap, and a value that is no positive number refuses the run: a loaded machine
// runs a suite with the scale raised instead of recording load timeouts, and a typo in the value never caps every
// test at NaN. Measured in a child bun per value, since the caps are read once at module load and the suite's own
// process may itself run under a scale.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mapValues } from "es-toolkit";
import { type Collected, runCollectedSync } from "../../../src/sandbox/process/util.ts";
import { CLI_CAP, SCALE_VARIABLE } from "./constants.ts";

setDefaultTimeout(CLI_CAP);

const PRELOAD = resolve(import.meta.dir, "preload.ts");

// The two cap modules and the script tests' package build cap, printed as one JSON object by a child bun: the scale,
// then every other export of each module and the one named cap, so a new export of either module is read as a cap.
const PRINT = [
  `import * as host from ${JSON.stringify(resolve(import.meta.dir, "constants.ts"))};`,
  `import * as profile from ${JSON.stringify(resolve(import.meta.dir, "../profile/constants.ts"))};`,
  `import { PACKAGE_BUILD_CAP } from ${JSON.stringify(resolve(import.meta.dir, "../../scripts/fixtures.ts"))};`,
  "const { CAP_SCALE: scale, SCALE_VARIABLE, scaled, ...caps } = host;",
  "console.log(JSON.stringify({ scale, caps: { host: caps, profile, scripts: { PACKAGE_BUILD_CAP } } }));",
].join("\n");

// A test that imports no cap: the preload alone decides whether it runs under an invalid scale.
const CAPLESS_TEST = `import { test } from "bun:test";

test("touches no cap", () => {});
`;

// Values that are no positive number, one per shape the read refuses.
const REFUSED = ["abc", "0", "-2", "Infinity"];

interface Loaded {
  readonly scale: number;
  readonly caps: Record<"host" | "profile" | "scripts", Record<string, number>>;
}

/** This process's environment with the variable at `value`, or unset for undefined. */
function envWith(value: string | undefined): Record<string, string | undefined> {
  const env = { ...process.env };
  delete env[SCALE_VARIABLE];
  if (value !== undefined) env[SCALE_VARIABLE] = value;

  return env;
}

/** A child bun that loads both cap modules with the variable at `value`. */
function loadCaps(value: string | undefined): Collected {
  return runCollectedSync([process.execPath, "-e", PRINT], {
    cwd: import.meta.dir,
    env: envWith(value),
  });
}

/** The scale and the caps a child printed under `value`; the load must have succeeded in silence. */
function loaded(value: string | undefined): Loaded {
  const run = loadCaps(value);
  expect({ code: run.code, stderr: run.stderr }).toEqual({ code: 0, stderr: "" });

  return JSON.parse(run.stdout) as Loaded;
}

/** A child `bun test` under the suite's preload, running the cap-free test file with the variable at `value`. */
function caplessRun(value: string): Collected {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-cap-scale-test-"));
  writeFileSync(join(scratch.path, "capless.test.ts"), CAPLESS_TEST);

  return runCollectedSync([process.execPath, "test", "--preload", PRELOAD, "./capless.test.ts"], {
    cwd: scratch.path,
    env: envWith(value),
  });
}

test("the scale multiplies every exported cap, and unset, empty, or 1 leaves each at its default", () => {
  const base = loaded(undefined);

  expect(base.scale).toBe(1);
  for (const caps of Object.values(base.caps)) {
    expect(Object.keys(caps).length).toBeGreaterThan(0);
    for (const cap of Object.values(caps)) expect(typeof cap).toBe("number");
  }

  expect(loaded("4")).toEqual({
    scale: 4,
    caps: mapValues(base.caps, (caps) => mapValues(caps, (cap) => cap * 4)),
  });
  expect(loaded("")).toEqual(base);
  expect(loaded("1")).toEqual(base);
});

test("a tiny scale floors every cap at 1 ms, since bun reads a zero as no timeout at all", () => {
  const base = loaded(undefined);

  expect(loaded("0.0000001")).toEqual({
    scale: 0.0000001,
    caps: mapValues(base.caps, (caps) => mapValues(caps, () => 1)),
  });
});

test.each(REFUSED)("%j refuses the run, naming the variable and the value", (value) => {
  const run = loadCaps(value);

  expect(run.code).toBe(1);
  expect(run.stderr).toContain(SCALE_VARIABLE);
  expect(run.stderr).toContain(JSON.stringify(value));
});

test("under the suite's preload, a file that imports no cap still refuses an invalid value before its tests run, and runs under a valid one", () => {
  const refused = caplessRun("abc");
  const run = caplessRun("2");

  expect(refused.code).toBe(1);
  expect(refused.stderr).toContain(SCALE_VARIABLE);
  expect(refused.stderr).toContain('"abc"');
  expect(refused.stderr).not.toContain("touches no cap");
  expect(run.code).toBe(0);
  expect(Bun.stripANSI(run.stderr)).toMatch(/\n 1 pass\n/);
});
