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
import { existsSync, mkdirSync } from "node:fs";
import { join, relative } from "node:path";
import { outputFileSync, readJsonSync, writeJsonSync } from "fs-extra/esm";
import {
  resolveHarness,
  to,
  type VerifyOptions,
  type VerifyResult,
  verify,
} from "../../../src/api/entry/index.ts";
import { harness as claudeCodeHarness } from "../../../src/harnesses/claude-code/harness/harness.ts";
import { NPM_REGISTRY_VARIABLE } from "../../../src/harnesses/contract/harness/npm.ts";
import { printHarnessRef } from "../../../src/harnesses/contract/records/records.ts";
import { harness as exampleHarness } from "../../../src/harnesses/example/harness/harness.ts";
import { binaryDir, type CacheRoot, PROBE_MODEL } from "../../../src/profile/store/records.ts";
import { readProfile, writeProfile } from "../../../src/profile/store/store.ts";
import { tempRoot } from "../../../src/shared/temp.ts";
import { FULL_SESSION } from "../../harnesses/claude-code/harness/fixtures.ts";
import {
  exampleProfile,
  HELLO_STEPS,
  HOME_TOOL,
  sessionOnlyFile,
  sessionWith,
  writeToolsFile,
} from "../../harnesses/example/harness/fixtures.ts";
import { WORKSPACE as RECORDED_WORKSPACE } from "../../harnesses/opencode/harness/foreign.ts";
import {
  buildStore,
  droppedConfigurationLine,
  fixture,
  fixtureStore,
  MALFORMED_PROJECT_CONFIGURATION,
  PROFILE as OPENCODE_PROFILE,
  profileUnder,
  type RowsFixture,
  type SchemaFixture,
  SESSION_MODEL,
} from "../../harnesses/opencode/harness/store.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { withVariable } from "../../helpers/host/env.ts";
import { unfetchedBinary, unreachableRegistry } from "../../helpers/host/npm.ts";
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
      lifted: [],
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
      lifted: [],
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
      lifted: [],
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
      lifted: [],
    });
    expect(probes).not.toHaveBeenCalled();
  },
  BUILD_CAP,
);

// The derived row's launch model is the id the asked label resolves to, settled before the id's profile is built: a
// build that then fails (its binary could not be fetched) leaves the id standing for the result. The check row
// fails as the derived row does, class and detail alike; the run's notice names the resolution once, however many
// rows made it (saidOnce). claude-code carries the case: a planted profile whose table lists the label, no profile
// under the id, and the registry unreachable, so the id's first-use build fails on its fetch.
test("verify reports the id a label resolved to as the launch model even when the id's profile build fails on its fetch", async () => {
  using cache = cacheScope();
  const authored = fixtureProfile(claudeCodeHarness);
  await writeProfile(cache.root, {
    ...authored,
    model_labels: [{ id: "labeled-id", label: "Labeled Id (High)" }],
  });
  const settled = { ...authored.harness, binary: undefined };
  const lines: string[] = [];
  // The fetch's refusal by its ref, the connection error's own words after it; nothing dropped before it.
  const unfetched = {
    outcome: "failed",
    class: "Error",
    detail: expect.stringMatching(unfetchedBinary(authored.harness)),
    dropped: [],
  } as const;

  const result = await withVariable(NPM_REGISTRY_VARIABLE, await unreachableRegistry(), () =>
    verify({
      harness: settled,
      file: FULL_SESSION,
      model: "Labeled Id (High)",
      notice: (line) => lines.push(line),
    }),
  );

  expect([result.model, result.launchModel]).toEqual(["Labeled Id (High)", "labeled-id"]);
  expect(result.steps.derived).toEqual({ step: "derived", ...unfetched });
  expect(result.steps.check).toEqual({
    step: "check",
    ...unfetched,
    homeOwned: [],
    launcherOwned: [],
    reordered: [],
    lifted: [],
  });
  // One notice line whether one row or both resolved the label: saidOnce drops a repeat of it.
  expect(lines.filter((line) => line.includes("under the name"))).toEqual([
    `${printHarnessRef(authored.harness)} shows labeled-id under the name "Labeled Id (High)", so the model is labeled-id`,
  ]);
});

// The derived step and the check each prepare the placement, and `request` says what the plug-in says about it
// before anything runs under it; verify's notice says it once. opencode carries the case, the one plug-in with
// the hook: its fixture store under a workspace holding the file, its profile planted under the session's model,
// the registry unreachable so the check fails on its fetch, after its placement is prepared. The example's run
// carries what `from` says (its file stamped above the verified version) to the same notice.
test("verify says a project configuration the harness drops as malformed once per run; a file that parses and a plug-in without the hook say nothing of one, and what from says reaches the caller", async () => {
  using cache = cacheScope();
  using root = tempRoot("verbatim-verify-notices-");
  const unreachable = await unreachableRegistry();
  const runOf = async (options: VerifyOptions) => {
    const lines: string[] = [];
    const result: VerifyResult = await withVariable(NPM_REGISTRY_VARIABLE, unreachable, () =>
      verify({ ...options, notice: (line) => lines.push(line) }),
    );

    return { lines, result };
  };

  await writeProfile(cache.root, profileUnder(SESSION_MODEL));
  const workspace = join(root.path, "workspace");
  const project = join(workspace, "opencode.json");
  const opencode = {
    harness: { ...OPENCODE_PROFILE.harness, binary: undefined },
    file: fixtureStore(join(root.path, "store")),
    workspace,
  };
  outputFileSync(project, MALFORMED_PROJECT_CONFIGURATION);
  const malformed = await runOf(opencode);
  writeJsonSync(project, { $schema: "https://opencode.ai/config.json" });
  const valid = await runOf(opencode);

  await writeProfile(cache.root, exampleProfile());
  const example = { ...exampleProfile().harness, binary: undefined };
  const written = await to({
    harness: example,
    atif: sessionWith(HELLO_STEPS, PROBE_MODEL),
    home: join(root.path, "example-home"),
  });
  const [file = ""] = written.paths;
  const stamped = readJsonSync(file) as { version: string };
  writeJsonSync(file, { ...stamped, version: "1.1.0" });
  const hookless = await runOf({ harness: example, file, fence: "none" });

  // Each run's derive ran, so its prepare said what it had; the check's fetch comes after its own prepare.
  const prepared = { derived: { outcome: "ok" } };
  expect(malformed.result.steps).toMatchObject({
    ...prepared,
    to: { outcome: "ok" },
    check: { outcome: "failed", detail: expect.stringContaining("binary could not be fetched: ") },
  });
  expect(valid.result.steps).toMatchObject(prepared);
  expect(hookless.result.steps).toMatchObject(prepared);
  const fetching = (harness: { name: string; version: string }) =>
    `fetching ${printHarnessRef(harness)} into ${binaryDir(cache.root, harness)}`;
  expect(malformed.lines).toEqual([
    droppedConfigurationLine(join(RECORDED_WORKSPACE, "opencode.json")),
    fetching(OPENCODE_PROFILE.harness),
  ]);
  expect(valid.lines).toEqual([fetching(OPENCODE_PROFILE.harness)]);
  expect(hookless.lines).toEqual([
    `example session written by 1.1.0; this plug-in is verified at ${example.version}`,
    fetching(example),
    expect.stringContaining("fence: none"),
  ]);
});

// The provider a step reads is resolved under the placement that step runs in, the one value `to` and `request`
// resolve for themselves (`toPlacement`: the cwd the session records, else the workspace asked as the kernel
// resolves it; `requestPlacement`: the roots as named, else an empty temp directory each, the claim the session
// records), never under the workspace as spelled: with no workspace named, and with one spelled relative, each step
// reads the session's provider as it does under an absolute one. Before, the reader met the spelling as a claim and
// refused it before any configuration was read, so every provider step failed.
test("verify resolves each step's provider under the step's own placement: no workspace and a relative one read as an absolute one does", async () => {
  using cache = cacheScope();
  using root = tempRoot("verbatim-verify-placement-");
  const unreachable = await unreachableRegistry();
  await writeProfile(cache.root, profileUnder(SESSION_MODEL));
  const file = fixtureStore(join(root.path, "store"));
  const given = join(root.path, "given");
  mkdirSync(given);
  const runOf = (workspace: string | undefined): Promise<VerifyResult> =>
    withVariable(NPM_REGISTRY_VARIABLE, unreachable, () =>
      verify({
        harness: { ...OPENCODE_PROFILE.harness, binary: undefined },
        file,
        ...(workspace === undefined ? {} : { workspace }),
      }),
    );

  const absolute = await runOf(given);
  const unnamed = await runOf(undefined);
  const spelled = await runOf(relative(process.cwd(), given));

  expect(absolute.launchRefusal).toBeUndefined();
  expect(absolute.launchProvider).toBeDefined();
  for (const run of [absolute, unnamed, spelled]) {
    expect(run.launchRefusal).toBeUndefined();
    expect(run.launchProvider).toBe(absolute.launchProvider);
    expect(run.steps.to.outcome).toBe("ok");
    expect(run.steps.derived.outcome).toBe("ok");
  }
});

// A session-only document (a session record, no trajectory) reads back through `from` and names no model to derive
// under: `modelOf` refuses it as every writer does, and the refusal is the from row with the later steps waiting
// on it, a kept folder holding no ATIF file of it. A verify that threw it instead ended the field script's batch
// with no output.
test("a session-only document is the from row, the writers' refusal by class, and the later steps wait on it with no ATIF file kept; verify throws nothing", async () => {
  using root = tempRoot("verbatim-verify-session-only-");
  const example = { ...exampleProfile().harness, binary: undefined };

  const result = await verify({
    harness: example,
    file: sessionOnlyFile(root.path),
    outDir: join(root.path, "kept"),
  });

  expect(result.steps).toEqual({
    lay: { step: "lay", outcome: "ok", note: "laid" },
    from: {
      step: "from",
      outcome: "failed",
      class: "UnwritableDocumentError",
      detail: "verbatim cannot write the document: the document holds no trajectory",
      dropped: [],
    },
    to: { step: "to", outcome: "skipped", after: "from" },
    derived: { step: "derived", outcome: "skipped", after: "from" },
    check: { step: "check", outcome: "skipped", after: "from" },
  });
  expect(result.model).toBeUndefined();
  expect(existsSync(result.layout.atif)).toBe(false);
});

// A session row naming a model that is no reference: the derive's provider resolution refuses it at the row's field,
// and so does the check's, since the request settles the document's own spelling itself where the caller named no
// model. Before this the derive's failure handed the check the recorded name as the caller's argument.
test("verify keeps a document model's provenance through a failed provider resolution: a store row naming a#b#c with no model given refuses the derive and the check at agent.model.name, never as a model given for the request", async () => {
  using cache = cacheScope();
  using root = tempRoot("verbatim-verify-settled-");
  const unreachable = await unreachableRegistry();
  await writeProfile(cache.root, profileUnder(SESSION_MODEL));
  const rows = fixture<RowsFixture>("session.json");
  const misspelled: RowsFixture = {
    ...rows,
    session_v2: (rows.session_v2 ?? []).map((row) => ({
      ...row,
      model: JSON.stringify({ id: "a#b#c", providerID: "anthropic" }),
    })),
  };
  const file = buildStore(
    join(root.path, "store"),
    fixture<SchemaFixture>("schema.json"),
    misspelled,
  );
  const workspace = join(root.path, "workspace");
  mkdirSync(workspace, { recursive: true });
  const result = await withVariable(NPM_REGISTRY_VARIABLE, unreachable, () =>
    verify({
      harness: { ...OPENCODE_PROFILE.harness, binary: undefined },
      file,
      workspace,
      notice: () => {},
    }),
  );

  const refusal = expect.stringContaining(
    'agent.model.name: "a#b#c" is no model reference the harness reads',
  );
  expect(result.steps).toMatchObject({
    derived: { outcome: "failed", detail: refusal },
    check: { outcome: "failed", detail: refusal },
  });
});
