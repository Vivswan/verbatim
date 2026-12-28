// `to` is the only writer users run: a session written somewhere the harness's own resume does not find it, or a
// workspace claimed from the wrong source, would make every converted session unusable without an error.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { writeAtifV2 } from "../../src/atif/write.ts";
import { FRESH } from "../../src/profile/probe/suite/fresh.ts";
import { BUILD_CAP } from "../shared/constants.ts";
import { type Fixture, fixture } from "./commands.ts";
import { verbatim } from "./run.ts";

let fx: Fixture;

beforeAll(async () => {
  fx = await fixture();
}, BUILD_CAP);

afterAll(async () => {
  await fx[Symbol.asyncDispose]();
});

test("the session lands under the home where the example's own locate finds it, with the workspace named", async () => {
  const home = join(fx.work, "home-given");

  const outcome = await verbatim(
    "to",
    "example",
    "--atif",
    fx.atif("fresh"),
    "--home",
    home,
    "--workspace",
    "/w",
  );

  expect(outcome.code).toBe(0);
  expect(outcome.stdout).toBe(
    `example@1.0.0 session probe-fresh under ${home}, workspace /w (given)\n${join(home, ".example", "sessions", "probe-fresh.json")}\n`,
  );
  expect(existsSync(join(home, ".example", "sessions", "probe-fresh.json"))).toBe(true);
});

test("the workspace defaults to the trajectory's cwd when it names one, else the process's, and says which", async () => {
  const [root] = FRESH.trajectory.trajectories;
  const withCwd = {
    ...FRESH.trajectory,
    trajectories: [
      { ...root, trajectory: { ...root?.trajectory, environments: [{ cwd: "/from/atif" }] } },
    ],
  };
  const path = join(fx.work, "with-cwd.atif.jsonl");
  await writeFile(path, writeAtifV2(withCwd as typeof FRESH.trajectory));

  const named = await verbatim(
    "to",
    "example",
    "--atif",
    path,
    "--home",
    join(fx.work, "home-cwd"),
  );
  const unnamed = await verbatim(
    "to",
    "example",
    "--atif",
    fx.atif("fresh"),
    "--home",
    join(fx.work, "home-proc"),
  );

  expect(named.stdout).toContain("workspace /from/atif (the trajectory's)");
  expect(unnamed.stdout).toContain(`workspace ${process.cwd()} (the process's)`);
});

test("a missing --home or --atif is a usage refusal with exit 2", async () => {
  const outcome = await verbatim("to", "example", "--atif", fx.atif("fresh"));

  expect(outcome.code).toBe(2);
  expect(outcome.stderr).toMatch(
    /^verbatim to: usage: verbatim to <harness>\[@<version>\] --atif <file> --home <dir> \[--workspace <dir>\] \[--isolate <fence>\]/,
  );
});
