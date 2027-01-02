// `verify` is the one command a user points at a harness's own session file: a step that crashed instead of
// reading as a row, a failure hidden behind a later step's success, one file's refusal aborting the files after
// it, or exit 0 over a failed row would each hide what the owner asked to see. The example runs the whole chain
// green; a codex rollout under a planted profile, with no binary to be had, shows the rows up to the check that
// cannot run.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { setInUnsafe } from "@thi.ng/paths";
import { VERIFY_STEPS, type VerifyResult } from "../../../src/api/entry/index.ts";
import { readAtifFile } from "../../../src/atif/v2/read.ts";
import { rowOf } from "../../../src/cli/session/verify.ts";
import { harnessNamed } from "../../../src/harnesses/contract/harness/registry.ts";
import { cacheRoot, PROBE_MODEL, profilePath } from "../../../src/profile/store/records.ts";
import { readProfile, writeProfile } from "../../../src/profile/store/store.ts";
import { isPresent } from "../../../src/shared/fs.ts";
import { HOME_TOOL, writeToolsFile } from "../../harnesses/example/harness/fixtures.ts";
import { atifText } from "../../helpers/atif/text.ts";
import { CLI_CAP } from "../../helpers/host/constants.ts";
import { listed, spelledDirectory } from "../../helpers/host/fs.ts";
import { cacheScope } from "../../helpers/profile/cache.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { EXAMPLE_KEY, type SuiteFixture } from "../../helpers/profile/example.ts";
import { fixtureProfile } from "../../helpers/profile/fixtures.ts";
import { exampleSessionFile, fixture } from "../app/fixture.ts";
import { verbatim, verbatimWith } from "../app/run.ts";

setDefaultTimeout(CLI_CAP);

const CODEX_ROLLOUT = resolve(import.meta.dir, "../../fixtures/sessions/codex/text-turn.jsonl");
const CODEX = "codex@0.180.0";
// A registry nothing answers at, so a binary fetched for the check fails at once instead of downloading.
const NO_REGISTRY = { VERBATIM_NPM_REGISTRY: "http://127.0.0.1:1" };

let fx: SuiteFixture;
// The example's own session file, written by `to` from the fresh suite member.
let raw: string;

function outcomesOf(result: VerifyResult): [string, string][] {
  return VERIFY_STEPS.map((step) => [step, result.steps[step].outcome]);
}

beforeAll(async () => {
  fx = await fixture();
  raw = await exampleSessionFile(fx);
  // The rollout names `example-model`, so the planted profile is stored under that string, the one `to` reads;
  // the fixture profile carries the current digests, so no step rebuilds it.
  const profile = fixtureProfile(harnessNamed("codex"));
  await writeProfile(cacheRoot(process.env), { ...profile, model: "example-model" });
}, BUILD_CAP);

afterAll(async () => {
  await fx[Symbol.asyncDispose]();
});

test(
  "the example's own session file runs every step green, the table has the five rows with their counts, the homes stay under --out-dir in the default layout, and the exit is 0",
  async () => {
    const out = join(fx.work, "kept");

    const outcome = await verbatim("verify", "example", raw, "--out-dir", out);

    expect(outcome.code).toBe(0);
    expect(outcome.stdout).toMatch(
      new RegExp(
        `^${RegExp.escape(raw)} \\(example@1\\.0\\.0\\)\n` +
          "  lay      ok       laid\n" +
          "  from     ok       1 trajectories, \\d+ steps\n" +
          "  to       ok       0 dropped\n" +
          "  derived  ok       \\d+ messages\n" +
          "  check    ok       no remainder\n$",
      ),
    );
    const kept = join(out, basename(raw));
    expect(existsSync(join(kept, "source-home", ".example", "sessions", "probe-fresh.json"))).toBe(
      true,
    );
    expect(existsSync(join(kept, "session.atif.jsonl"))).toBe(true);
    expect(existsSync(join(kept, "target-home", ".example", "sessions", "probe-fresh.json"))).toBe(
      true,
    );
  },
  BUILD_CAP,
);

// A kept folder spelled through a linked directory and `..` names one directory to the kernel and another to a
// lexical join: the homes land where the kernel put it, the laid session is found there, and nothing appears at
// the collapsed spelling.
test(
  "--out-dir spelled through a linked directory and `..` keeps the homes where the kernel resolves it, and nothing lands at the collapsed spelling",
  async () => {
    using scratch = mkdtempDisposableSync(join(fx.work, "verify-spelled-"));
    const { spelled, physical, laid } = spelledDirectory(scratch.path, "linked and `..`");
    if (typeof physical !== "string")
      throw new Error("the spelling names a directory outside UTF-8");

    const outcome = await verbatim("verify", "example", raw, "--out-dir", spelled);

    expect(outcome.code).toBe(0);
    expect(listed(scratch.path)).toEqual([...laid]);
    const laidSession = join(
      physical,
      basename(raw),
      "source-home",
      ".example",
      "sessions",
      "probe-fresh.json",
    );
    expect(isPresent(laidSession)).toBe(true);
  },
  BUILD_CAP,
);

test(
  "--json gives one record per file with the five verdicts, what to wrote on its row, and a layout whose temp root is gone once the run ends",
  async () => {
    const outcome = await verbatim("verify", "example", raw, "--json");

    expect(outcome.code).toBe(0);
    const [result, ...rest] = JSON.parse(outcome.stdout) as VerifyResult[];
    expect(rest).toEqual([]);
    expect(result?.file).toBe(raw);
    expect(outcomesOf(result as VerifyResult)).toEqual([
      ["lay", "ok"],
      ["from", "ok"],
      ["to", "ok"],
      ["derived", "ok"],
      ["check", "ok"],
    ]);
    expect(result?.steps.to).toMatchObject({
      outcome: "ok",
      written: { sessionId: "probe-fresh" },
    });
    expect(result?.layout.target.home).toBe(result?.layout.target.userHome);
    expect(existsSync(result?.layout.root ?? "")).toBe(false);
  },
  BUILD_CAP,
);

test(
  "a --home whose tools file adds a tool the profile lacks is the home's own: the check row is ok and counts the class, the exit is 0, and --json carries the count",
  async () => {
    const home = join(fx.work, "home-with-tool");
    mkdirSync(home, { recursive: true });
    writeToolsFile(home, JSON.stringify([HOME_TOOL]));

    const table = await verbatim("verify", "example", raw, "--home", home);
    const json = await verbatim("verify", "example", raw, "--home", home, "--json");

    expect(table.code).toBe(0);
    expect(table.stdout).toMatch(/\n {2}check {4}ok {7}home-owned: tools 1\n$/);
    expect(json.code).toBe(0);
    const [result] = JSON.parse(json.stdout) as VerifyResult[];
    expect(result?.steps.check).toEqual({
      step: "check",
      outcome: "ok",
      note: "home-owned: tools 1",
      homeOwned: [{ kind: "tools", entries: 1 }],
      launcherOwned: [],
      reordered: [],
      lifted: [],
    });
  },
  BUILD_CAP,
);

// The field script prints the same rows, and README promises the classes on the row: a failed check that dropped
// them would hide the home's classes, or the launcher's leaf, wherever drift also stands.
test("a failed check row carries the classes the check set aside after its class, as the ok row does; a failed row with none shows its class alone", () => {
  const detail = "1 entries under system; home-owned: tools 1";
  const failed = {
    step: "check",
    outcome: "failed",
    class: "remainder",
    detail,
    dropped: [],
  } as const;
  const entrypoint = { kind: "entrypoint", path: "body.metadata.user_id" } as const;

  expect(
    rowOf({
      ...failed,
      homeOwned: [{ kind: "tools", entries: 1 }],
      launcherOwned: [],
      reordered: [],
      lifted: [],
    }),
  ).toEqual({ step: "check", outcome: "failed", cell: "remainder; home-owned: tools 1" });
  expect(
    rowOf({ ...failed, homeOwned: [], launcherOwned: [entrypoint], reordered: [], lifted: [] }),
  ).toEqual({
    step: "check",
    outcome: "failed",
    cell: "remainder; launcher-owned: entrypoint at body.metadata.user_id",
  });
  expect(
    rowOf({
      ...failed,
      homeOwned: [],
      launcherOwned: [],
      reordered: [],
      lifted: [{ kind: "skill-listing", path: "body.messages[24]" }],
    }),
  ).toEqual({
    step: "check",
    outcome: "failed",
    cell: "remainder; unstable: skill-listing at body.messages[24]",
  });
  expect(
    rowOf({
      ...failed,
      homeOwned: [],
      launcherOwned: [],
      reordered: ["body.messages[2].content"],
      lifted: [],
    }),
  ).toEqual({
    step: "check",
    outcome: "failed",
    cell: "remainder; reordered within one batch, the result-order reorder: body.messages[2].content",
  });
  expect(
    rowOf({
      ...failed,
      homeOwned: [{ kind: "tools", entries: 1 }],
      launcherOwned: [entrypoint],
      reordered: [],
      lifted: [],
    }),
  ).toEqual({
    step: "check",
    outcome: "failed",
    cell: "remainder; home-owned: tools 1; launcher-owned: entrypoint at body.metadata.user_id",
  });
  expect(
    rowOf({
      step: "check",
      outcome: "failed",
      class: "Error",
      detail: "x",
      dropped: [],
      homeOwned: [],
      launcherOwned: [],
      reordered: [],
      lifted: [],
    }),
  ).toEqual({ step: "check", outcome: "failed", cell: "Error" });
});

// A real harness's rollout under its hand-authored profile, with no binary installed or fetchable: the rows up to
// the check are verdicts of their own, and the check that cannot run is a row with a class, not a crash.
test(
  "a codex rollout lays, reads, writes, and derives under the planted profile, and the check that cannot get a binary is a failed row with a class",
  async () => {
    const outcome = await verbatimWith(NO_REGISTRY, "verify", CODEX, CODEX_ROLLOUT, "--json");

    expect(outcome.code).toBe(1);
    const [result] = JSON.parse(outcome.stdout) as VerifyResult[];
    expect(outcomesOf(result as VerifyResult)).toEqual([
      ["lay", "ok"],
      ["from", "ok"],
      ["to", "ok"],
      ["derived", "ok"],
      ["check", "failed"],
    ]);
    expect(result?.steps.check).toMatchObject({
      outcome: "failed",
      class: expect.stringMatching(/Error$/),
    });
    expect(result?.steps.from).toMatchObject({ outcome: "ok", note: "1 trajectories, 4 steps" });
  },
  BUILD_CAP,
);

// The request runs under the id a label resolves to through the profile's labels, and a field run resumes the
// harness under the same string: the result carries it as `launchModel` beside the asked label, and every step,
// the live check included, is green under the example's own profile.
test(
  "--model naming a label the profile's labels show an id under: to reads the recorded model's profile, derived and check the id's, " +
    "the result naming the label as the model and the id as the launch model, on a cached id and on one built for an uninstalled version",
  async () => {
    const cache = cacheRoot(process.env);
    const exact = await readProfile(cache, EXAMPLE_KEY);
    // Every profile of the version carries the listing's table; one planted under another id stands in for the
    // rest, the probe name's own left as built, and nothing stands under the label itself.
    await writeProfile(cache, {
      ...exact,
      model: "sibling-model",
      model_labels: [{ id: PROBE_MODEL, label: "Example Label (High)" }],
    });

    const outcome = await verbatim(
      "verify",
      "example",
      raw,
      "--json",
      "--model",
      "Example Label (High)",
    );

    expect(outcome.code).toBe(0);
    const [result] = JSON.parse(outcome.stdout) as VerifyResult[];
    expect([result?.model, result?.launchModel]).toEqual(["Example Label (High)", PROBE_MODEL]);
    expect(outcomesOf(result as VerifyResult)).toEqual(VERIFY_STEPS.map((step) => [step, "ok"]));

    // An uninstalled version with the recorded model's profile planted, the table in it, and the id's absent: verify
    // builds the id's profile before the request from the version's fetched binary, as every first-use build does
    // for a version no binary on PATH serves.
    const uninstalled = { name: "example", version: "9.9.9" };
    await writeProfile(cache, {
      ...exact,
      harness: uninstalled,
      model_labels: [{ id: "listed-model", label: "Listed Label (High)" }],
    });
    const built = await verbatim(
      "verify",
      "example@9.9.9",
      raw,
      "--json",
      "--model",
      "Listed Label (High)",
    );

    expect(built.code).toBe(0);
    const [builtResult] = JSON.parse(built.stdout) as VerifyResult[];
    expect([builtResult?.model, builtResult?.launchModel]).toEqual([
      "Listed Label (High)",
      "listed-model",
    ]);
    expect(outcomesOf(builtResult as VerifyResult)).toEqual(
      VERIFY_STEPS.map((step) => [step, "ok"]),
    );
  },
  2 * BUILD_CAP,
);

// verify prepares each step's profile under the key that step reads: `to` the recorded model's under the provider
// the written session runs under, derived and check the resolved id's under the same provider, each step resolving
// it for itself. Pinned on an uninstalled version with an empty cache, where every key a step reads is built on
// first use from the fetched binary: the cache ends with the one profile every step read, the probe name's under the
// provider, and none under the bare key.
test(
  "a session naming a declared provider, on an uninstalled version with an empty cache, runs every step green: to under the recorded model's key, derived and check under the resolved id's, each under the provider",
  async () => {
    const { document } = await readAtifFile(fx.atif("fresh"));
    const named = join(fx.work, "provider.atif.jsonl");
    writeFileSync(
      named,
      atifText(
        setInUnsafe(
          document,
          ["trajectories", 0, "trajectory", "agent", "model", "provider"],
          "example-provider",
        ),
      ),
    );
    const home = join(fx.work, "provider-home");
    const written = await verbatim("to", "example", "--atif", named, "--home", home);
    expect(written.code).toBe(0);
    const session = join(home, ".example", "sessions", "probe-fresh.json");

    using cache = cacheScope();
    const outcome = await verbatimWith(
      { XDG_CACHE_HOME: dirname(cache.root) },
      "verify",
      "example@9.9.9",
      session,
      "--json",
    );

    expect(outcome.code).toBe(0);
    const [result] = JSON.parse(outcome.stdout) as VerifyResult[];
    expect([result?.model, result?.launchModel]).toEqual([PROBE_MODEL, PROBE_MODEL]);
    expect(outcomesOf(result as VerifyResult)).toEqual(VERIFY_STEPS.map((step) => [step, "ok"]));
    const uninstalled = { name: "example", version: "9.9.9" };
    expect(existsSync(profilePath(cache.root, { harness: uninstalled, model: PROBE_MODEL }))).toBe(
      false,
    );
    expect(
      existsSync(
        profilePath(cache.root, {
          harness: uninstalled,
          model: PROBE_MODEL,
          provider: "example-provider",
        }),
      ),
    ).toBe(true);
  },
  3 * BUILD_CAP,
);

test(
  "--model naming a model with no profile leaves to green under the trajectory's, and derived is the row that fails",
  async () => {
    const outcome = await verbatimWith(
      NO_REGISTRY,
      "verify",
      CODEX,
      CODEX_ROLLOUT,
      "--json",
      "--model",
      "another-model",
    );

    expect(outcome.code).toBe(1);
    const [result] = JSON.parse(outcome.stdout) as VerifyResult[];
    // The lookup failed before any label could resolve, so a field run would still resume under the asked string.
    expect([result?.model, result?.launchModel]).toEqual(["another-model", "another-model"]);
    expect(outcomesOf(result as VerifyResult)).toEqual([
      ["lay", "ok"],
      ["from", "ok"],
      ["to", "ok"],
      ["derived", "failed"],
      ["check", "failed"],
    ]);
  },
  BUILD_CAP,
);

test(
  "an --out-dir folder that already holds something is a failed lay row, so no earlier run's session is read as this file's",
  async () => {
    const out = join(fx.work, "kept-before");
    const folder = join(out, basename(raw));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "stale"), "");

    const outcome = await verbatim("verify", "example", raw, "--out-dir", out, "--json");

    expect(outcome.code).toBe(1);
    const [result] = JSON.parse(outcome.stdout) as VerifyResult[];
    expect(result?.steps.lay).toMatchObject({
      outcome: "failed",
      class: "Error",
      detail: expect.stringContaining("is not empty"),
    });
    expect(outcomesOf(result as VerifyResult).slice(1)).toEqual(
      ["from", "to", "derived", "check"].map((step) => [step, "skipped"]),
    );
    expect(existsSync(join(folder, "source-home"))).toBe(false);
    expect(existsSync(join(folder, "stale"))).toBe(true);
  },
  BUILD_CAP,
);

test(
  "an --out-dir that is a regular file is a failed lay row, not a crash",
  async () => {
    const blocker = join(fx.work, "blocker");
    writeFileSync(blocker, "");

    const outcome = await verbatim("verify", "example", raw, "--out-dir", blocker, "--json");

    expect(outcome.code).toBe(1);
    const [result] = JSON.parse(outcome.stdout) as VerifyResult[];
    expect(result?.steps.lay).toMatchObject({ outcome: "failed", class: "Error" });
    expect(outcomesOf(result as VerifyResult).slice(1)).toEqual(
      ["from", "to", "derived", "check"].map((step) => [step, "skipped"]),
    );
  },
  BUILD_CAP,
);

test(
  "a file that is no session is a failed lay row naming its class, the rest skipped after it, the next file still runs whole, and the exit is 1",
  async () => {
    const stray = join(fx.work, "stray.txt");
    writeFileSync(stray, "not a session");

    const outcome = await verbatim("verify", "example", stray, raw);

    expect(outcome.code).toBe(1);
    expect(outcome.stdout).toMatch(
      new RegExp(
        `^${RegExp.escape(stray)} \\(example@1\\.0\\.0\\)\n` +
          "  lay      failed   Error\n" +
          "  from     skipped  after lay\n" +
          "  to       skipped  after lay\n" +
          "  derived  skipped  after lay\n" +
          "  check    skipped  after lay\n" +
          `${RegExp.escape(raw)} \\(example@1\\.0\\.0\\)\n` +
          "  lay      ok       laid\n",
      ),
    );
  },
  BUILD_CAP,
);

test.each([
  ["--id with two files", ["--id", "probe-fresh"], /--id names one session, so it takes one file/],
  [
    "--out-dir with two files of one name",
    ["--out-dir", "KEPT"],
    /--out-dir keeps one folder per file name; two of the files share one/,
  ],
])(
  "%s is a usage refusal with exit 2 and nothing run",
  async (_name, flags, message) => {
    const kept = join(fx.work, "kept-twice");
    const given = flags.map((flag) => (flag === "KEPT" ? kept : flag));

    const outcome = await verbatim("verify", "example", raw, raw, ...given);

    expect(outcome.code).toBe(2);
    expect(outcome.stdout).toBe("");
    expect(outcome.stderr).toMatch(message);
    expect(existsSync(kept)).toBe(false);
  },
  BUILD_CAP,
);
