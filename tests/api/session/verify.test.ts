// `verify` through the library tells the home's own content from drift on the check row, by the paths the plug-in
// declares.
//
// A home whose tools file adds a tool the profile lacks is the field case (the plugins of a caller's home extend
// the tool list): one undifferentiated remainder before, now an ok row counting the class; a prompt change planted
// in the stored profile is the control, drift that still fails, and beside the tools file the failed row carries
// both.
//
// The cache is the test's own scope, which the plant goes with, and the preload puts the launcher's variables
// back after every test, so the build, the plant, and every run share the one test.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { resolveHarness, to, verify } from "../../../src/api/entry/index.ts";
import { type CacheRoot, PROBE_MODEL } from "../../../src/profile/store/records.ts";
import { readProfile, writeProfile } from "../../../src/profile/store/store.ts";
import { HOME_TOOL, writeToolsFile } from "../../harnesses/example/harness/fixtures.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { cacheScope } from "../../helpers/profile/cache.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { builtExample } from "../../helpers/profile/example.ts";

setDefaultTimeout(STORE_CAP);

const KEY = { harness: { name: "example", version: "1.0.0" }, model: PROBE_MODEL };
const PLANTED = " Planted.";
const SCRATCH_HOME_LINE = "the live side ran in a scratch home; --home lays a copy of yours";

// A home whose tools file adds the one tool the profile lacks.
function homeWithTool(work: string, name: string): string {
  const home = join(work, name);
  mkdirSync(home, { recursive: true });
  writeToolsFile(home, JSON.stringify([HOME_TOOL]));

  return home;
}

// The stored profile with its prompt text changed, so the derived system text differs from the live one.
async function plantPrompt(root: CacheRoot): Promise<void> {
  const built = await readProfile(root, KEY);
  await writeProfile(root, {
    ...built,
    prompt: { ...built.prompt, text: `${built.prompt.text}${PLANTED}` },
  });
}

test(
  "a home's tools file is the home's own on the check row (ok, the class counted, the run green; none without the home); a planted prompt change is drift (a failed row naming the system root), the class counted beside it when both stand",
  async () => {
    using cache = cacheScope();
    await using fx = await builtExample();
    const example = await resolveHarness({ harness: { name: "example" } });
    const written = await to({
      harness: example,
      atif: fx.atif("fresh"),
      home: join(fx.work, "raw"),
    });
    const raw = written.paths[0] ?? "";

    const owned = await verify({
      harness: example,
      file: raw,
      home: homeWithTool(fx.work, "home-tool"),
    });
    const bare = await verify({ harness: example, file: raw });
    await plantPrompt(cache.root);
    const drifted = await verify({ harness: example, file: raw });
    const both = await verify({
      harness: example,
      file: raw,
      home: homeWithTool(fx.work, "home-both"),
    });

    expect(owned.steps.check).toEqual({
      step: "check",
      outcome: "ok",
      note: "home-owned: tools 1",
      homeOwned: [{ kind: "tools", entries: 1 }],
      launcherOwned: [],
      reordered: [],
    });
    expect(Object.values(owned.steps).map((verdict) => verdict.outcome)).toEqual([
      "ok",
      "ok",
      "ok",
      "ok",
      "ok",
    ]);
    expect(bare.steps.check).toEqual({
      step: "check",
      outcome: "ok",
      note: "no remainder",
      homeOwned: [],
      launcherOwned: [],
      reordered: [],
    });
    expect(drifted.steps.check).toEqual({
      step: "check",
      outcome: "failed",
      class: "remainder",
      detail: `1 entries under system; ${SCRATCH_HOME_LINE}`,
      dropped: [],
      homeOwned: [],
      launcherOwned: [],
      reordered: [],
    });
    expect(both.steps.check).toEqual({
      step: "check",
      outcome: "failed",
      class: "remainder",
      detail: "1 entries under system; home-owned: tools 1",
      dropped: [],
      homeOwned: [{ kind: "tools", entries: 1 }],
      launcherOwned: [],
      reordered: [],
    });
  },
  BUILD_CAP,
);
