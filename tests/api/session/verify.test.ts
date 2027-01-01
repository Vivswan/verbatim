// `verify` through the library tells the home's own content from drift on the check row, by the paths the plug-in
// declares.
//
// A home whose tools file adds a tool the profile lacks (the plugins of a caller's home extend the tool list) is an
// ok row counting the class, not a remainder; a prompt change planted in the stored profile is the control, drift
// that still fails, and beside the tools file the failed row carries both.
//
// The cache is the test's own scope, which the plant goes with, and the preload puts the launcher's variables
// back after every test, so the build, the plant, and every run share the one test.
import { expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { resolveHarness, to, verify } from "../../../src/api/entry/index.ts";
import { harness as claudeCodeHarness } from "../../../src/harnesses/claude-code/harness/harness.ts";
import { printHarnessRef } from "../../../src/harnesses/contract/records/records.ts";
import { harness as exampleHarness } from "../../../src/harnesses/example/harness/harness.ts";
import { type CacheRoot, PROBE_MODEL } from "../../../src/profile/store/records.ts";
import { readProfile, writeProfile } from "../../../src/profile/store/store.ts";
import { NPM_REGISTRY_VARIABLE } from "../../../src/shared/npm.ts";
import { FULL_SESSION } from "../../harnesses/claude-code/harness/fixtures.ts";
import { HOME_TOOL, writeToolsFile } from "../../harnesses/example/harness/fixtures.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { withVariable } from "../../helpers/host/env.ts";
import { unreachableRegistry } from "../../helpers/host/npm.ts";
import { cacheScope } from "../../helpers/profile/cache.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { builtExample } from "../../helpers/profile/example.ts";
import { fixtureProfile } from "../../helpers/profile/fixtures.ts";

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
  "a home's tools file is the home's own on the check row (ok, the class counted; none without the home); a planted prompt change is drift (a failed row naming the system root), the class counted beside it; PATH is never probed after the settle",
  async () => {
    using cache = cacheScope();
    await using fx = await builtExample();
    const example = await resolveHarness({ harness: { name: "example" } });
    // The settle took the verified version from the cache; every step after builds and runs from it, so the
    // launcher's probe never runs again (a build handed the bare name as an explicit version once probed here).
    using probes = spyOn(exampleHarness.launch, "binary");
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
    expect(probes).not.toHaveBeenCalled();
  },
  BUILD_CAP,
);

// The derived row's launch model is the id the asked label resolves to, settled before the id's profile is built: a
// build that then fails (its binary could not be fetched) leaves the id standing, so the result and the check row
// carry it and nothing announces the label a second time. claude-code carries the case: a planted profile whose
// table lists the label, no profile under the id, and the registry unreachable, so the id's first-use build fails on
// its fetch.
test("verify reports the id a label resolved to as the launch model even when the id's profile build fails on its fetch", async () => {
  using cache = cacheScope();
  const authored = fixtureProfile(claudeCodeHarness);
  await writeProfile(cache.root, {
    ...authored,
    model_labels: [{ id: "labeled-id", label: "Labeled Id (High)" }],
  });
  const settled = { ...authored.harness, binary: undefined };
  const lines: string[] = [];
  const unfetched = {
    outcome: "failed",
    detail: expect.stringContaining("binary could not be fetched: "),
  };

  const result = await withVariable(NPM_REGISTRY_VARIABLE, await unreachableRegistry(), () =>
    verify({
      harness: settled,
      file: FULL_SESSION,
      model: "Labeled Id (High)",
      notice: (line) => lines.push(line),
    }),
  );

  expect([result.model, result.launchModel]).toEqual(["Labeled Id (High)", "labeled-id"]);
  expect(result.steps.derived).toMatchObject(unfetched);
  expect(result.steps.check).toMatchObject(unfetched);
  // The table resolves the label once, for the derived row; the check row takes the id and resolves nothing.
  expect(lines.filter((line) => line.includes("under the name"))).toEqual([
    `${printHarnessRef(authored.harness)} shows labeled-id under the name "Labeled Id (High)", so the model is labeled-id`,
  ]);
});
