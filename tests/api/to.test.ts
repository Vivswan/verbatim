// `to` through the library: the result names the version it settled on, the session's files, and the workspace with
// its source (the trajectory's first environment, else the caller's, else the process's cwd); a store that cannot
// carry a field refuses by type before anything is written, `dropUnsupported` lists what it dropped, and a write that
// fails after the drop still names it. The command tests pin the printed lines; this pins the records a caller gets
// and the errors it catches.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setInUnsafe } from "@thi.ng/paths";
import {
  type ResolvedHarness,
  resolveHarness,
  to,
  UnsupportedFieldsError,
  WriteAfterDropError,
} from "../../src/api/index.ts";
import { readAtifFile } from "../../src/atif/v2/read.ts";
import { writeAtifV2 } from "../../src/atif/v2/write.ts";
import { FRESH } from "../../src/profile/probe/suite/fresh.ts";
import { cacheRoot, type Profile } from "../../src/profile/store/records.ts";
import { writeProfile } from "../../src/profile/store/store.ts";
import { withRecordedCwd } from "../harnesses/example/harness/fixtures.ts";
import { BUILD_CAP } from "../helpers/profile/constants.ts";
import { builtExample, type SuiteFixture } from "../helpers/profile/example.ts";

// The codex fixture profile, planted in the launcher's cache so codex@0.179.0 needs no binary: the one plug-in among
// the CLI's with a store that cannot carry what the suite's trajectories say, and the two paths it names for FRESH.
const CODEX_PROFILE = resolve(import.meta.dir, "../fixtures/sessions/codex/profile.json");
const CODEX_ID = { name: "codex", version: "0.179.0" };
const CODEX: ResolvedHarness = { ...CODEX_ID, binary: undefined };
const CODEX_REFUSES = ["status", "steps[1].stop_reason"];

let fx: SuiteFixture;
let example: ResolvedHarness;

beforeAll(async () => {
  fx = await builtExample();
  example = await resolveHarness({ harness: { name: "example" } });
}, BUILD_CAP);

afterAll(async () => {
  await fx[Symbol.asyncDispose]();
});

test("the result names the settled version, the session's files, and the workspace by its source", async () => {
  const home = join(fx.work, "home");
  const cwdPath = join(fx.work, "with-cwd.atif.jsonl");
  await writeFile(cwdPath, writeAtifV2(withRecordedCwd(FRESH.trajectory, "/from/atif/")));

  const given = await to({ harness: example, atif: fx.atif("fresh"), home, workspace: "/w" });
  const fromTrajectory = await to({ harness: example, atif: cwdPath, home });
  // A recording names the cwd the session had, so it is kept whatever directory the caller names; an empty one
  // names no directory and claims nothing.
  const both = await to({ harness: example, atif: cwdPath, home, workspace: "/w" });
  const emptyPath = join(fx.work, "empty-cwd.atif.jsonl");
  await writeFile(emptyPath, writeAtifV2(withRecordedCwd(FRESH.trajectory, "")));
  const emptied = await to({ harness: example, atif: emptyPath, home, workspace: "/w" });
  const fromProcess = await to({ harness: example, atif: fx.atif("fresh"), home });
  // The caller's spelling reaches `to`'s writer as it is: nothing is resolved on its way (`request` resolves the
  // directory as its tree, and the recorded cwd is the claim under both).
  const slashed = await to({ harness: example, atif: fx.atif("fresh"), home, workspace: "/w/" });

  expect(given).toEqual({
    harness: { name: "example", version: "1.0.0" },
    sessionId: "probe-fresh",
    paths: [join(home, ".example", "sessions", "probe-fresh.json")],
    workspace: { path: "/w", source: "given" },
    dropped: [],
  });
  // The recorded cwd reaches the writer as recorded, its separator included, as the caller's spelling does.
  expect(fromTrajectory.workspace).toEqual({ path: "/from/atif/", source: "trajectory" });
  expect(both.workspace).toEqual({ path: "/from/atif/", source: "trajectory" });
  expect(emptied.workspace).toEqual({ path: "/w", source: "given" });
  expect(fromProcess.workspace).toEqual({ path: process.cwd(), source: "process" });
  expect(slashed.workspace).toEqual({ path: "/w/", source: "given" });
  expect(existsSync(given.paths[0] ?? "")).toBe(true);
});

test("a store that cannot carry a field refuses by type with every path and writes nothing; dropUnsupported drops exactly those and lists them", async () => {
  await writeProfile(
    cacheRoot(process.env),
    JSON.parse(readFileSync(CODEX_PROFILE, "utf8")) as Profile,
  );
  const home = join(fx.work, "home-codex");
  const options = { harness: CODEX, atif: fx.atif("fresh"), home };

  const refusal = await to(options).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(refusal).toBeInstanceOf(UnsupportedFieldsError);
  expect((refusal as UnsupportedFieldsError).paths.toSorted()).toEqual(CODEX_REFUSES);
  expect(existsSync(home)).toBe(false);

  const dropped = await to({ ...options, dropUnsupported: true });
  expect(dropped.harness).toEqual(CODEX_ID);
  expect(dropped.dropped.map((field) => field.path).toSorted()).toEqual(CODEX_REFUSES);
  expect(dropped.paths.every((path) => existsSync(path))).toBe(true);

  const file = join(fx.work, "home-is-a-file");
  await writeFile(file, "");
  const failed = await to({ ...options, home: file, dropUnsupported: true }).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(failed).toBeInstanceOf(WriteAfterDropError);
  expect((failed as WriteAfterDropError).dropped.map((field) => field.path).toSorted()).toEqual(
    CODEX_REFUSES,
  );
  expect((failed as WriteAfterDropError).cause).toBeInstanceOf(Error);
});

test("a document whose agent names an empty model writes under the probe name's profile, as one naming none does", async () => {
  const document = readAtifFile(fx.atif("fresh")).document;
  const unnamed = join(fx.work, "to-unnamed.atif.jsonl");
  await writeFile(
    unnamed,
    writeAtifV2(
      setInUnsafe(document, ["trajectories", 0, "trajectory", "agent", "model", "name"], ""),
    ),
  );
  const home = join(fx.work, "home-unnamed");
  // No binary to build with: the write succeeds only off the probe name's stored profile.
  const settled: ResolvedHarness = { ...example, binary: undefined };

  const result = await to({ harness: settled, atif: unnamed, home });

  expect(result.harness).toEqual({ name: "example", version: "1.0.0" });
  expect(result.paths).toHaveLength(1);
});
