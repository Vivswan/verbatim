// `request` is the product: a derived request that differs from what the harness sends, a --check that passes on
// a difference or prints on none, an inexact profile served as derived or refused under --check, where a plug-in
// author watches the remainder shrink, or a wrong --as shape would each hand a caller a request the harness never
// sends or hide the one it does. A --check difference that named no step, or a --map that placed a message at the
// wrong step, would send that author to the wrong part of the trajectory; a field the store cannot carry derived
// from in silence would hand a caller a request built from more than the harness ever sees, so every mode refuses
// as `to` does and the one flag drops and lists.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { cpSync, existsSync, mkdtempDisposableSync, readdirSync } from "node:fs";
import { mkdir, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { escapeRegExp, omit, uniq } from "es-toolkit";
import which from "which";
import { from, printHarnessRef, sessionDocumentOf } from "../../../src/api/entry/index.ts";
import { rootTrajectory } from "../../../src/atif/document/model.ts";
import { parseAtifV2, readAtifFile } from "../../../src/atif/v2/read.ts";
import { writeAtifFile } from "../../../src/atif/v2/write.ts";
import { harness as antigravityHarness } from "../../../src/harnesses/antigravity/harness/harness.ts";
import type { Conversation } from "../../../src/harnesses/antigravity/harness/records.ts";
import { readTrajectory } from "../../../src/harnesses/antigravity/session/read.ts";
import { writeConversation } from "../../../src/harnesses/antigravity/store/store.ts";
import { harness as claudeCodeHarness } from "../../../src/harnesses/claude-code/harness/harness.ts";
import { NPM_REGISTRY_VARIABLE } from "../../../src/harnesses/contract/harness/npm.ts";
import { INSTALLED } from "../../../src/harnesses/contract/records/records.ts";
import { withoutFields } from "../../../src/harnesses/contract/walk/paths.ts";
import { RECORD_KEYS } from "../../../src/harnesses/contract/walk/walk.ts";
import { harness as exampleHarness } from "../../../src/harnesses/example/harness/harness.ts";
import {
  EXAMPLE_HEAD,
  EXAMPLE_MAX_TOKENS,
  HOOKS_FILE,
  READ_FILE_TOOL,
  TURNS_MODE,
} from "../../../src/harnesses/example/harness/records.ts";
import { splitSessionFile } from "../../../src/harnesses/example/session/read.ts";
import { unsupportedFields } from "../../../src/harnesses/example/walk/walk.ts";
import { SUMMARY_TURN } from "../../../src/profile/probe/runner/run.ts";
import { LONG_STEPS } from "../../../src/profile/probe/suite/long.ts";
import { SUITE_TRAJECTORIES } from "../../../src/profile/probe/suite/trajectories.ts";
import {
  agentStep,
  document,
  toolAction,
  userStep,
} from "../../../src/profile/probe/suite/util.ts";
import {
  binaryDir,
  cacheRoot,
  type Profile,
  profileOf,
} from "../../../src/profile/store/records.ts";
import { writeProfile } from "../../../src/profile/store/store.ts";
import { isPresent } from "../../../src/shared/fs.ts";
import { fieldPath } from "../../../src/shared/json.ts";
import { readFixture } from "../../fixtures/sessions/antigravity/build.ts";
import {
  CONVERSATION,
  imageEntry,
  withMediaResult,
} from "../../harnesses/antigravity/harness/shared.ts";
import {
  beforeCompaction,
  FOREIGN_ATIF,
  FULL_TREE,
  SESSION_ID,
} from "../../harnesses/claude-code/harness/fixtures.ts";
import { CLAUDE_BINARY, claudeStub } from "../../harnesses/claude-code/launch/fixtures.ts";
import {
  FAILING_COMMAND,
  FAILING_TAIL,
  HOOK_COMMAND,
  HOOK_OUTPUT,
  hooksText,
  writeHooksFile,
} from "../../harnesses/example/harness/fixtures.ts";
import { endedDocument } from "../../harnesses/opencode/harness/refusals.ts";
import { PROFILE as OPENCODE_PROFILE } from "../../harnesses/opencode/harness/store.ts";
import { droppedPaths, refusedPaths } from "../../helpers/atif/dropped.ts";
import { atifText } from "../../helpers/atif/text.ts";
import { CLI_CAP, SANDBOX_CAP } from "../../helpers/host/constants.ts";
import { entriesUnder, spelledDirectory } from "../../helpers/host/fs.ts";
import { unreachableRegistry } from "../../helpers/host/npm.ts";
import { cacheScope } from "../../helpers/profile/cache.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import type { SuiteFixture } from "../../helpers/profile/example.ts";
import {
  builtProfile,
  declaringTools,
  exampleBinary,
  exampleProfile,
} from "../../helpers/profile/example.ts";
import { fixtureProfile } from "../../helpers/profile/fixtures.ts";
import { CLAIM, claimingAtif, measuredClaim } from "../../sandbox/process/fixtures.ts";
import { fixture, nestedRootFile } from "../app/fixture.ts";
import { nonsenseClaude } from "../app/nonsense-claude.ts";
import { verbatim, verbatimWith } from "../app/run.ts";

// The claude-code fixture profile's version, which derives with no binary once the profile is planted in the
// test's own cache: its store refuses the with-image suite member at the image's path.
const CLAUDE_CODE = printHarnessRef(fixtureProfile(claudeCodeHarness).harness);
// The opencode fixture profile's version, which derives with no binary the same way: its store drops a system step
// without a compaction, and its derive refuses a compaction turn whose history ends on a completed compaction, by path.
const OPENCODE = printHarnessRef(OPENCODE_PROFILE.harness);
// The image's output list, which the drop of its one element empties, so the writer names the list whole.
const IMAGE_OUTPUT = "steps[1].actions[0].output";
// The one field of the after-compaction member the example's store has no place for.
const COMPACTION_COUNT = "steps[7].compaction.tokens_before";
// Every mode of `request`, by the flags that pick it.
const MODES = [
  { way: "plain", mode: [] },
  { way: "--live", mode: ["--live"] },
  { way: "--check", mode: ["--check"] },
  { way: "--map", mode: ["--map"] },
  { way: "--map --live", mode: ["--map", "--live"] },
];

// A command's own lines of a stderr text: a live mode may add a notice line of the tool's, which is no part of
// what the command says, so those are set aside.
function ownLines(text: string): string {
  return text
    .split("\n")
    .filter((line) => !line.startsWith("verbatim: "))
    .join("\n");
}

// The long suite member as the example renders it: a user message per user step, one assistant message and one
// results message per agent step with calls (the one result's call, or the step where there are two), the turn.
const LONG_MAP = [
  "system[0]     the profile's prompt",
  "messages[0]   step 1",
  "messages[1]   step 2",
  "messages[2]   step 2, action call-1",
  "messages[3]   step 3",
  "messages[4]   step 3, action call-2",
  "messages[5]   step 4",
  "messages[6]   step 4, action call-3",
  "messages[7]   step 5",
  "messages[8]   step 5, action call-4",
  "messages[9]   step 6",
  "messages[10]  step 6",
  "messages[11]  step 7",
  "messages[12]  the turn",
  "",
].join("\n");

// A trajectory whose own words spell slot markers: a user turn and a tool result, which no filler may touch.
const SPELLED = document("probe-spelled", [
  userStep("What does the file say about {model}?"),
  agentStep("Reading.", [
    toolAction("call-1", "read_file", { path: "notes.txt" }, "the file says {cwd} and {home}"),
  ]),
  agentStep("It mentions them."),
]);

const REFUSALS: readonly [name: string, args: string[], stderr: RegExp][] = [
  [
    "no --atif",
    ["--turn", "x"],
    /^verbatim request: required option '--atif <file>' not specified/,
  ],
  [
    "neither --turn nor --compact",
    ["--atif", "ATIF"],
    /^verbatim request: one of --turn <text> or --compact is required\nSee: verbatim request --help$/m,
  ],
  [
    "both --turn and --compact",
    ["--atif", "ATIF", "--turn", "x", "--compact"],
    /option '--compact' cannot be used with option '--turn <text>'/,
  ],
  [
    "an unknown --as",
    ["--atif", "ATIF", "--turn", "x", "--as", "xml"],
    /option '--as <shape>' argument 'xml' is invalid\. Allowed choices are neutral, wire, anthropic/,
  ],
  [
    "a malformed --date",
    ["--atif", "ATIF", "--turn", "x", "--date", "yesterday"],
    /option '--date <YYYY-MM-DD>' argument 'yesterday' is invalid\. a calendar day is YYYY-MM-DD/,
  ],
  [
    "a --date the calendar lacks",
    ["--atif", "ATIF", "--turn", "x", "--date", "2026-02-30"],
    /option '--date <YYYY-MM-DD>' argument '2026-02-30' is invalid\. a calendar day is YYYY-MM-DD/,
  ],
  [
    "--check with --live",
    ["--atif", "ATIF", "--turn", "x", "--check", "--live"],
    /option '--check' cannot be used with option '--live'/,
  ],
  [
    "--date with --live, whose binary keeps its own clock",
    ["--atif", "ATIF", "--turn", "x", "--date", "2024-02-29", "--live"],
    /option '--date <YYYY-MM-DD>' cannot be used with option '--live'/,
  ],
  [
    "--date with --check, whose live side keeps its own clock",
    ["--atif", "ATIF", "--turn", "x", "--date", "2024-02-29", "--check"],
    /option '--date <YYYY-MM-DD>' cannot be used with option '--check'/,
  ],
  [
    "--check with --as",
    ["--atif", "ATIF", "--turn", "x", "--check", "--as", "wire"],
    /option '--check' cannot be used with option '--as <shape>'/,
  ],
  [
    "--check with --as neutral, the shape the printed request defaults to",
    ["--atif", "ATIF", "--turn", "x", "--check", "--as", "neutral"],
    /option '--check' cannot be used with option '--as <shape>'/,
  ],
  [
    "--check with --map",
    ["--atif", "ATIF", "--turn", "x", "--check", "--map"],
    /option '--check' cannot be used with option '--map'/,
  ],
  [
    "--map with --as",
    ["--atif", "ATIF", "--turn", "x", "--map", "--as", "wire"],
    /option '--map' cannot be used with option '--as <shape>'/,
  ],
  [
    "--keep-session without --live, whose run writes the session it keeps",
    ["--atif", "ATIF", "--turn", "x", "--keep-session", "/nonexistent/kept"],
    /^verbatim request: option '--keep-session <dir>' needs option '--live'\nSee: verbatim request --help$/m,
  ],
  [
    "--keep-session with --check, which runs the binary under no --live",
    ["--atif", "ATIF", "--turn", "x", "--check", "--keep-session", "/nonexistent/kept"],
    /^verbatim request: option '--keep-session <dir>' needs option '--live'/,
  ],
];

// Two faults at once, and which the command names first: the line parses whole, in commander's order (a wrong value
// as it is read, then a required flag missing, then a conflict), before the action runs; the action checks the turn
// and the flag that needs another, which the parser cannot hold, then settles the harness, and only then reads a
// file or a profile.
const FIRST_ERRORS: readonly [name: string, args: string[], stderr: RegExp][] = [
  [
    "a missing turn before an unknown harness",
    ["nope", "--atif", "ATIF"],
    /^verbatim request: one of --turn <text> or --compact is required/,
  ],
  [
    "--keep-session without --live before an unknown harness",
    ["nope", "--atif", "ATIF", "--turn", "x", "--keep-session", "/nonexistent/kept"],
    /^verbatim request: option '--keep-session <dir>' needs option '--live'/,
  ],
  [
    "a missing --atif before the --check and --live conflict",
    ["example", "--check", "--live"],
    /^verbatim request: required option '--atif <file>' not specified/,
  ],
  [
    "a wrong --fence before a missing file",
    ["example", "--atif", "/nonexistent/missing.atif.jsonl", "--turn", "x", "--fence", "bad"],
    /^verbatim request: option '--fence <fence>' argument 'bad' is invalid\. Allowed choices are /,
  ],
  [
    "a missing turn before a missing file",
    ["example", "--atif", "/nonexistent/missing.atif.jsonl"],
    /^verbatim request: one of --turn <text> or --compact/,
  ],
  [
    "a wrong --as before a missing file",
    ["example", "--atif", "/nonexistent/missing.atif.jsonl", "--turn", "x", "--as", "xml"],
    /^verbatim request: option '--as <shape>' argument 'xml' is invalid/,
  ],
  [
    "a wrong --date before a missing file",
    ["example", "--atif", "/nonexistent/missing.atif.jsonl", "--turn", "x", "--date", "yesterday"],
    /^verbatim request: option '--date <YYYY-MM-DD>' argument 'yesterday' is invalid/,
  ],
  [
    "a wrong --as before a missing profile",
    ["example@9.9.9", "--atif", "ATIF", "--turn", "x", "--as", "xml"],
    /^verbatim request: option '--as <shape>' argument 'xml' is invalid/,
  ],
  [
    "a wrong --date before a missing turn",
    ["example", "--atif", "ATIF", "--date", "yesterday"],
    /^verbatim request: option '--date <YYYY-MM-DD>' argument 'yesterday' is invalid/,
  ],
  [
    "a wrong --as before a missing turn",
    ["example", "--atif", "ATIF", "--as", "xml"],
    /^verbatim request: option '--as <shape>' argument 'xml' is invalid/,
  ],
  [
    "an unknown harness before a missing file",
    ["nope", "--atif", "/nonexistent/missing.atif.jsonl", "--turn", "x"],
    /^verbatim request: unknown harness "nope"/,
  ],
];

// Nearly every case launches the CLI, many more than once, so the file, its planting cases included, runs under
// the CLI cap.
setDefaultTimeout(CLI_CAP);

/** The cap of a test that runs `turns` fenced live turns of the example, each --check counted as one. */
function liveTurnsCap(turns: number): number {
  return CLI_CAP + turns * SANDBOX_CAP;
}

let fx: SuiteFixture;
let exact: Profile;

beforeAll(async () => {
  fx = await fixture();
  exact = await builtProfile();
}, BUILD_CAP);

afterAll(async () => {
  await fx[Symbol.asyncDispose]();
});

// Every mode takes the session as the example's store carries it: with --drop-unsupported the paths its writer
// refuses (after-compaction's count) are dropped and listed once on stderr under each mode, the derived request
// included, as `to --drop-unsupported` lists them, and --check judges the two on that one history.
test.each(SUITE_TRAJECTORIES.map((entry) => [entry.name, entry.trajectory] as const))(
  "%s: the derived wire body equals the live one, --check prints nothing with exit 0, and every mode lists what the example refuses, once",
  async (name, member) => {
    const refused = unsupportedFields(member).map((field) => field.path);
    const turn = ["--atif", fx.atif(name), "--turn", "Next.", "--drop-unsupported"];
    const derived = await verbatim("request", "example", ...turn, "--as", "wire");
    const live = await verbatim("request", "example", ...turn, "--as", "wire", "--live");
    const check = await verbatim("request", "example", ...turn, "--check");
    const compaction = await verbatim(
      "request",
      "example",
      "--atif",
      fx.atif(name),
      "--compact",
      "--check",
      "--drop-unsupported",
    );

    expect(derived.code).toBe(0);
    expect(derived.stderr.split("\n").filter((line) => line !== "")).toHaveLength(refused.length);
    expect(live.code).toBe(0);
    expect(derived.stdout).toBe(live.stdout);
    expect(check).toMatchObject({ code: 0, stdout: "" });
    expect(compaction).toMatchObject({ code: 0, stdout: "" });
    expect([derived, live, check, compaction].map((run) => droppedPaths(run.stderr))).toEqual([
      refused,
      refused,
      refused,
      refused,
    ]);
  },
  liveTurnsCap(3),
);

// The map branch lists what the write dropped as the request branches do: both map modes on the member the
// example refuses print the one dropped path once, beside the map.
test.for([
  { way: "--map", mode: ["--map"] },
  { way: "--map --live", mode: ["--map", "--live"] },
])(
  "request $way --drop-unsupported lists what the example refuses, once, beside the map",
  async ({ mode }) => {
    const outcome = await verbatim(
      "request",
      "example",
      "--atif",
      fx.atif("after-compaction"),
      "--turn",
      "Next.",
      "--drop-unsupported",
      ...mode,
    );

    expect(outcome.code).toBe(0);
    expect(outcome.stdout).toMatch(/^system\[0\]/);
    expect(droppedPaths(outcome.stderr)).toEqual([COMPACTION_COUNT]);
  },
);

test("--date takes a calendar day, a leap day included; the example's prompt carries no date slot, so the body is the same", async () => {
  const turn = ["--atif", fx.atif("fresh"), "--turn", "Next.", "--as", "wire"];
  const dated = await verbatim("request", "example", ...turn, "--date", "2024-02-29");
  const undated = await verbatim("request", "example", ...turn);

  expect(dated.code).toBe(0);
  expect(dated.stdout).toBe(undated.stdout);
});

// The claim is the trajectory's recorded cwd, a path every host's planner accepts, so where the scratch sits (a
// TMPDIR under /dev, say, which the planner refuses as a claim) decides nothing; the workspace supplies the files,
// bound at the claim under the run's upper, so the measurement asks for the overlay. A session once recorded its
// cwd at a checkout with its node_modules, and --check and --live refused it at a bound of 100000 entries while
// copying the workspace into the sandbox: the second workspace holds a generated tree past that bound under its
// node_modules, which decides nothing now that the workspace is bound, never copied.
const PAST_THE_OLD_BOUND = 100_001;
const AT_THE_RECORDED_CWD =
  "--check on a trajectory recording a cwd, with a workspace%s holding an AGENTS.md: the live turn runs with the workspace at the recorded cwd and the check is empty, " +
  "or is refused naming the cwd and every fence's failure, never the workspace's size; the derivation reads the AGENTS.md either way";

test.each([
  ["", 0],
  [" past the old copy bound", PAST_THE_OLD_BOUND],
])(AT_THE_RECORDED_CWD, async (_size, entries) => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-agents-workspace-"));
  const workspace = join(scratch.path, "checkout");
  await mkdir(workspace);
  await writeFile(join(workspace, "AGENTS.md"), "Answer in one line.\n");
  if (entries > 0) entriesUnder(join(workspace, "node_modules"), entries);
  const atif = await claimingAtif(fx.atif("fresh"), fx.work);
  const claiming = await measuredClaim(CLAIM, await exampleBinary(), {
    kind: "overlay",
    lower: workspace,
  });
  const flags = ["--atif", atif, "--turn", "Next.", "--workspace", workspace];

  const check = await verbatim("request", "example", ...flags, "--check");
  const derived = await verbatim("request", "example", ...flags, "--as", "wire");

  expect(JSON.parse(derived.stdout).system).toContain("Answer in one line.");
  expect(check.stderr).not.toContain("entries");
  if (!claiming.placed) {
    expect(check.code).toBe(2);
    expect(check.stderr).toContain(`no fence shows the workspace at ${CLAIM}: `);
    // Every backend's failure, named in the pick's order.
    const named = claiming.probes.map(({ fence, tool }) =>
      check.stderr.indexOf(`${fence} (${tool}): `),
    );
    expect(named.every((index, position) => index > (named[position - 1] ?? -1))).toBe(true);
    return;
  }

  expect(check).toMatchObject({ code: 0, stdout: "" });
  expect(check.stderr).toContain(
    `fence: ${claiming.fence} (${claiming.tool}), the workspace at ${CLAIM}`,
  );
});

// The home slot fills with the harness home the placement settled on, named or laid under --user-home. Spelled
// through a linked directory and `..`, a lexical join named a home that was not there, so the slot is compared
// against the kernel's directory; the plain spelling is the control. The built profile gets a home slot, which the
// example's own build never prints.
test.each(["plain", "linked and `..`"] as const)(
  "--home and --user-home spelled %s fill the home slot with the directory the kernel reaches, the harness home named or laid under --user-home",
  async (spelling) => {
    using cache = cacheScope();
    using harnessScratch = mkdtempDisposableSync(join(fx.work, "harness-home-"));
    using osScratch = mkdtempDisposableSync(join(fx.work, "user-home-"));
    const harnessHome = spelledDirectory(harnessScratch.path, spelling);
    const userHome = spelledDirectory(osScratch.path, spelling);
    if (typeof harnessHome.physical !== "string" || typeof userHome.physical !== "string")
      throw new Error(`${spelling} names a directory outside UTF-8`);
    const { gaps, ...fields } = omit(exact, ["derived_exact"]);
    await writeProfile(
      cache.root,
      profileOf(
        {
          ...fields,
          prompt: {
            ...exact.prompt,
            text: `${exact.prompt.text} The home is {home}.`,
            slots: ["home"],
          },
        },
        { ...gaps, slots: [{ kind: "home", note: "the harness home path" }] },
      ),
    );

    const turn = ["request", "example", "--atif", fx.atif("fresh"), "--turn", "Next."];
    const named = await verbatim(
      ...turn,
      "--home",
      harnessHome.spelled,
      "--user-home",
      userHome.spelled,
    );
    const defaulted = await verbatim(...turn, "--user-home", userHome.spelled);

    expect(named.code).toBe(0);
    expect(JSON.parse(named.stdout).system[0].text).toContain(
      `The home is ${await realpath(harnessHome.physical)}.`,
    );
    expect(defaulted.code).toBe(0);
    expect(JSON.parse(defaulted.stdout).system[0].text).toContain(
      `The home is ${await realpath(userHome.physical)}.`,
    );
  },
);

test("a marker the document itself spells, in a turn or a tool result, survives derive, and --check agrees", async () => {
  const path = join(fx.work, "spelled.atif.jsonl");
  await writeFile(path, atifText(SPELLED));

  const derived = await verbatim(
    "request",
    "example",
    "--atif",
    path,
    "--turn",
    "Explain {model} on {date}.",
  );
  const check = await verbatim(
    "request",
    "example",
    "--atif",
    path,
    "--turn",
    "Explain {model} on {date}.",
    "--check",
  );

  expect(derived.code).toBe(0);
  const messages = JSON.parse(derived.stdout).messages as { parts: { text?: string }[] }[];
  expect(messages.at(-1)?.parts[0]?.text).toBe("Explain {model} on {date}.");
  expect(JSON.stringify(messages)).toContain("the file says {cwd} and {home}");
  expect(JSON.parse(derived.stdout).model).toBe("probe-model");
  expect(check).toMatchObject({ code: 0, stdout: "" });
});

test("a slot marked in a measured field the plug-in copies is filled for the request: the control for the fill", async () => {
  using cache = cacheScope();
  const workspace = join(fx.work, "control-workspace");
  await mkdir(workspace, { recursive: true });
  const { gaps, ...fields } = omit(exact, ["derived_exact"]);
  await writeProfile(
    cache.root,
    profileOf(
      {
        ...fields,
        prompt: {
          ...exact.prompt,
          text: `${exact.prompt.text} The workspace is {cwd}.`,
          slots: ["cwd"],
        },
      },
      { ...gaps, slots: [{ kind: "cwd", note: "the workspace path the session claims" }] },
    ),
  );

  const derived = await verbatim(
    "request",
    "example",
    "--atif",
    fx.atif("fresh"),
    "--turn",
    "Next.",
    "--workspace",
    workspace,
  );

  expect(derived.code).toBe(0);
  expect(JSON.parse(derived.stdout).system[0].text).toContain(`The workspace is ${workspace}.`);
  expect(JSON.parse(derived.stdout).system[0].text).not.toContain("{cwd}");
});

// Runs the CLI's request twice, each writing the session and deriving under the stood-up profile.
test("--as neutral and --as anthropic print the same request in the two shapes; a slot value comes from the flags", async () => {
  // The named model's profile, stood up from the built one so no build runs here, under a key of this file's own.
  using cache = cacheScope();
  await writeProfile(cache.root, { ...exact, model: "cli-other-model" });

  const neutral = await verbatim(
    "request",
    "example",
    "--atif",
    fx.atif("fresh"),
    "--turn",
    "Next.",
    "--model",
    "cli-other-model",
  );
  const anthropic = await verbatim(
    "request",
    "example",
    "--atif",
    fx.atif("fresh"),
    "--turn",
    "Next.",
    "--as",
    "anthropic",
    "--model",
    "cli-other-model",
  );

  expect(JSON.parse(neutral.stdout)).toMatchObject({
    model: "cli-other-model",
    messages: expect.any(Array),
  });
  expect(JSON.parse(anthropic.stdout)).toMatchObject({
    path: "/v1/messages",
    ...EXAMPLE_HEAD,
    body: { model: "cli-other-model", max_tokens: 1024 },
  });
  expect(JSON.parse(neutral.stdout).messages.at(-1)).toEqual({
    role: "user",
    parts: [{ type: "text", text: "Next." }],
    origin: { from: "turn" },
  });
});

test("--map on the derived request names each message's step, call, or the turn, as the fixture lays them out; the live one, mapped through the derived request for the same placement, names every step the same", async () => {
  const turn = ["--atif", fx.atif("long"), "--turn", "Now summarize them."];
  const derived = await verbatim("request", "example", ...turn, "--map");
  const live = await verbatim("request", "example", ...turn, "--map", "--live");

  expect(derived).toEqual({ code: 0, stdout: LONG_MAP, stderr: "" });
  expect(live.code).toBe(0);
  expect(live.stdout).toBe(LONG_MAP);
  const named = uniq([...live.stdout.matchAll(/step (\d+)/g)].map((match) => match[1]));
  expect(named.sort()).toEqual(LONG_STEPS.map((_step, index) => String(index + 1)).sort());
});

test("--map --live with a derive the plug-in refuses says so and maps the live request by its calls and its order: the turn placed nowhere", async () => {
  using cache = cacheScope();
  await writeProfile(cache.root, {
    ...exact,
    request: { ...exact.request, compact: null },
    sessions: { ...exact.sessions, compact: null },
  });

  const live = await verbatim(
    "request",
    "example",
    "--atif",
    fx.atif("fresh"),
    "--compact",
    "--map",
    "--live",
  );

  expect(live.code).toBe(0);
  expect(live.stderr).toContain(
    "the derived request could not be built, so the live one is mapped by its calls and its order: the profile holds no compaction request to clone",
  );
  expect(live.stdout).toBe(
    [
      "system[0]    no step",
      "messages[0]  step 1",
      "messages[1]  step 2",
      "messages[2]  no step",
      "",
    ].join("\n"),
  );
});

test("--check with a planted difference in a message names the step beside it: the compaction prompt is the turn", async () => {
  using cache = cacheScope();
  await writeProfile(cache.root, {
    ...exact,
    wrapping: { ...exact.wrapping, compaction_prompt: "Summarize everything." },
  });

  const check = await verbatim(
    "request",
    "example",
    "--atif",
    fx.atif("fresh"),
    "--compact",
    "--check",
  );

  expect(check.code).toBe(1);
  expect(check.stdout).toContain(
    "--- body.messages[2].content (the turn)\tderived\n+++ body.messages[2].content (the turn)\tlive\n",
  );
  expect(check.stdout).toContain("-Summarize everything.");
});

test("an inexact profile refuses the derived request, names the open gap kinds, and points at --live", async () => {
  using cache = cacheScope();
  await writeProfile(cache.root, exampleProfile({ ...exact }, ["system", "tools"]));

  const derived = await verbatim(
    "request",
    "example",
    "--atif",
    fx.atif("fresh"),
    "--turn",
    "Next.",
  );
  const live = await verbatim(
    "request",
    "example",
    "--atif",
    fx.atif("fresh"),
    "--turn",
    "Next.",
    "--live",
  );

  const dated = await verbatim(
    "request",
    "example",
    "--atif",
    fx.atif("fresh"),
    "--turn",
    "Next.",
    "--date",
    "2024-02-29",
  );

  expect(derived.code).toBe(2);
  expect(derived.stderr).toBe(
    "verbatim request: the derived request under the resumed history is off for example@1.0.0: open gaps system, tools (system: system differs; tools: tools differs); run with --live\n",
  );
  expect(live.code).toBe(0);
  // A dated line cannot take --live as it stands, so the way out names the flag to leave behind.
  expect(dated.code).toBe(2);
  expect(dated.stderr).toEndWith(
    "open gaps system, tools (system: system differs; tools: tools differs); run with --live, without --date\n",
  );
});

// The refusal at a version other than the verified one is where a caller went to GAPS.md for the version that
// serves: it names the verified version after the open kinds, before the way out; the case above, at the verified
// version itself, is the control that names none.
test("an inexact profile of another version than the verified one refuses naming the verified version", async () => {
  using cache = cacheScope();
  await writeProfile(
    cache.root,
    exampleProfile({ ...exact, harness: { name: "example", version: "2.0.0" } }, ["system"]),
  );

  const derived = await verbatim(
    "request",
    "example@2.0.0",
    "--atif",
    fx.atif("fresh"),
    "--turn",
    "Next.",
  );

  expect(derived.code).toBe(2);
  expect(derived.stderr).toBe(
    "verbatim request: the derived request under the resumed history is off for example@2.0.0: open gaps system (system: system differs); the verified version is example@1.0.0; run with --live\n",
  );
});

// A bare name is the verified version from the cache, whatever PATH holds: with the profile stored, a request
// derives with no probe and no fetch (a broken `claude` on PATH is never run); with none stored, the build on first
// use fetches the binary as `profile build` would, and a fetch the registry refuses is the refusal, naming the
// version and the command that fetches it ahead, with nothing left under the binaries folder. `@installed` is the
// binary on PATH, here a stand-in reporting the verified version that marks its run, so the planted profile serves it
// and the marker tells its route from the bare one. The PATH holds the launcher and git (the derive's git slot reads
// it) beside the stand-in, so no shipped harness's binary is found.
test("request on a bare name derives from the verified version's stored profile without reading PATH; with none stored a refused fetch names the version and profile build and leaves nothing; @installed takes the binary on PATH", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-request-no-binary-"));
  using cache = cacheScope();
  const plugin = claudeCodeHarness;
  const verified = { name: plugin.name, version: plugin.lines.current };
  const ref = printHarnessRef(verified);
  const folder = binaryDir(cache.root, verified);
  const broken = nonsenseClaude(scratch.path);
  const bin = join(scratch.path, "bin");
  await symlink(process.execPath, join(bin, "bun"));
  await symlink(await which("git"), join(bin, "git"));
  const env = {
    PATH: bin,
    SHELL: "/bin/bash",
    [NPM_REGISTRY_VARIABLE]: await unreachableRegistry(),
  };
  const line = (name: string) => ["request", name, "--atif", FOREIGN_ATIF, "--turn", "Next."];

  const refused = await verbatimWith(env, ...line(plugin.name));

  expect(refused.code).toBe(2);
  const named = escapeRegExp(ref);
  expect(refused.stderr).toMatch(
    new RegExp(
      [
        `^verbatim: building the profile of ${named} under the model example-model on first use`,
        `verbatim: fetching ${named} into ${escapeRegExp(folder)}`,
        `verbatim request: the ${named} binary could not be fetched: .*ECONNREFUSED.*; ` +
          `\`verbatim profile build ${plugin.name} --rebuild\` fetches it ahead of the next run\n$`,
      ].join("\n"),
    ),
  );
  expect(readdirSync(dirname(folder))).toEqual([]);
  expect(existsSync(broken.marker)).toBe(false);

  await writeProfile(cache.root, { ...fixtureProfile(plugin), model: "example-model" });
  const derived = await verbatimWith(env, ...line(plugin.name));

  expect([derived.code, derived.stderr]).toEqual([0, ""]);
  expect(JSON.parse(derived.stdout).harness).toEqual(verified);
  expect(existsSync(broken.marker)).toBe(false);
  expect(readdirSync(dirname(folder))).toEqual([]);

  await writeFile(
    join(bin, CLAUDE_BINARY),
    `#!/bin/sh\necho ran >> "${broken.marker}"\n${claudeStub(verified.version).script}\n`,
    { mode: 0o755 },
  );
  const installed = await verbatimWith(env, ...line(`${plugin.name}@${INSTALLED}`));

  expect([installed.code, installed.stderr]).toEqual([0, ""]);
  expect(JSON.parse(installed.stdout).harness).toEqual(verified);
  expect(existsSync(broken.marker)).toBe(true);
  expect(readdirSync(dirname(folder))).toEqual([]);
});

// The example ships its binary in the package, and a bare name still takes the verified version from the cache: on
// an empty cache the first request fetches it (the example's fetch bundles the shipped script), builds the profile
// on first use, and serves the derived request; the next request finds both and says nothing.
test(
  "request on a bare example with an empty cache fetches the verified version, builds its profile on first use, and serves; the next request fetches and builds nothing",
  async () => {
    using cache = cacheScope();
    const verified = { name: "example", version: exampleHarness.lines.current };
    const folder = binaryDir(cache.root, verified);
    const line = ["request", "example", "--atif", fx.atif("fresh"), "--turn", "Next."];

    const first = await verbatim(...line);
    const second = await verbatim(...line);

    expect(first.code).toBe(0);
    expect(first.stderr.split("\n").slice(0, 2)).toEqual([
      `verbatim: building the profile of example@1.0.0 under the model probe-model on first use`,
      `verbatim: fetching example@1.0.0 into ${folder}`,
    ]);
    expect(JSON.parse(first.stdout).harness).toEqual(verified);
    expect((await builtProfile()).binary.startsWith(folder)).toBe(true);
    expect([second.code, second.stderr]).toEqual([0, ""]);
    expect(JSON.parse(second.stdout).harness).toEqual(verified);
  },
  BUILD_CAP,
);

// The derived request carries the tools the trajectory declares, as listed, a tool the profile's probe never
// measured among them (the session supplies the tools, the profile the framing), on the dated line too; the live
// run sends the script's own list.
test(
  "a trajectory declaring a tool the profile does not offer derives with it in the tools, dated or not",
  async () => {
    const planted = await declaringTools(fx, "declared-more", [
      { name: "read_file" },
      { name: "run_shell" },
    ]);
    const line = ["request", "example", "--atif", planted, "--turn", "Next."];
    // A declared tool without a schema prints as an opaque tool, its name inside its body.
    const names = (outcome: { stdout: string }): string[] =>
      (
        JSON.parse(outcome.stdout) as { tools: { name?: string; body?: { name: string } }[] }
      ).tools.map((tool) => tool.name ?? tool.body?.name ?? "");

    const derived = await verbatim(...line);
    const dated = await verbatim(...line, "--date", "2024-02-29");
    const live = await verbatim(...line, "--live");

    expect(derived.code).toBe(0);
    expect(names(derived)).toEqual(["read_file", "run_shell"]);
    expect(dated.code).toBe(0);
    expect(names(dated)).toEqual(["read_file", "run_shell"]);
    expect(live.code).toBe(0);
    expect(names(live)).toEqual(["read_file"]);
  },
  CLI_CAP,
);

test("--check on a profile forced inexact still runs both paths and prints the remainder, exit 1, where plain request refuses", async () => {
  using cache = cacheScope();
  await writeProfile(
    cache.root,
    exampleProfile(
      { ...exact, prompt: { ...exact.prompt, text: `${exact.prompt.text} Be brief.` } },
      ["system"],
    ),
  );

  const check = await verbatim(
    "request",
    "example",
    "--atif",
    fx.atif("fresh"),
    "--turn",
    "Next.",
    "--check",
  );
  const derived = await verbatim(
    "request",
    "example",
    "--atif",
    fx.atif("fresh"),
    "--turn",
    "Next.",
  );

  expect(check.code).toBe(1);
  expect(check.stdout).toContain(
    "--- body.system (the profile's prompt)\tderived\n+++ body.system (the profile's prompt)\tlive\n",
  );
  expect(check.stdout).toContain("Be brief.");
  expect(derived.code).toBe(2);
  expect(derived.stderr).toContain("open gaps system (system: ");
});

test(
  "a turn the harness answers with no model call: --live and --check refuse by name, and the derive refuses by name too, so the two agree",
  async () => {
    const turn = ["--atif", fx.atif("fresh"), "--turn", "/help"];
    const live = await verbatim("request", "example", ...turn, "--live");
    const check = await verbatim("request", "example", ...turn, "--check");
    const derived = await verbatim("request", "example", ...turn);

    expect(live).toMatchObject({ code: 2, stdout: "" });
    expect(live.stderr).toEndWith(
      "verbatim request: the harness made no model call for this user turn\n",
    );
    expect(check).toMatchObject({ code: 2, stdout: "" });
    expect(check.stderr).toEndWith(
      "verbatim request: the harness made no model call for this user turn\n",
    );
    expect(derived.code).toBe(2);
    expect(derived.stderr).toContain('the example answers "/help" itself and makes no model call');
  },
  liveTurnsCap(2),
);

// The hooks file under --home names a command the script starts outside the process: the derive refuses by the
// file with the one way out, --check refuses the same after its live run with the flag to leave behind, --live
// runs the command inside the fence, the wire body's prompt ending with what it printed, and a command that fails
// stops the live turn with the file and the exit reason behind the turn's exit.
test(
  "a hooks file under --home: the derive and --check refuse naming the file and SessionStart, --check's hint names the flag to leave behind, --live carries the hook's output, and a failing command's reason reaches --live's error",
  async () => {
    const home = join(fx.work, "hooked-home");
    writeHooksFile(home, hooksText(HOOK_COMMAND));
    const file = join(await realpath(home), HOOKS_FILE);
    const turn = ["--atif", fx.atif("fresh"), "--turn", "Next.", "--home", home];
    const refusal = `verbatim request: ${file} sets SessionStart, whose command's output the script folds into its prompt; the derive starts no hook outside the process (GAPS external-runs); run with --live`;

    const derived = await verbatim("request", "example", ...turn);
    const check = await verbatim("request", "example", ...turn, "--check");
    const live = await verbatim("request", "example", ...turn, "--as", "wire", "--live");

    expect([derived.code, derived.stdout]).toEqual([2, ""]);
    expect(derived.stderr).toEndWith(`${refusal}, which leaves it to the harness\n`);
    expect([check.code, check.stdout]).toEqual([2, ""]);
    expect(ownLines(check.stderr)).toEndWith(
      `${refusal}, without --check, which leaves it to the harness\n`,
    );
    expect(live.code).toBe(0);
    expect(JSON.parse(live.stdout).system).toEndWith(`\n\n${HOOK_OUTPUT}`);

    writeHooksFile(home, hooksText(FAILING_COMMAND));
    const failed = await verbatim("request", "example", ...turn, "--live");

    expect([failed.code, failed.stdout]).toEqual([2, ""]);
    expect(failed.stderr).toMatch(
      new RegExp(
        `^verbatim request: request --live: the user turn exited 1: the example script exited 1: .*${escapeRegExp(HOOKS_FILE)}${escapeRegExp(FAILING_TAIL)}$`,
        "m",
      ),
    );
  },
  liveTurnsCap(3),
);

test.each(REFUSALS)("%s is refused with exit 2", async (_name, args, stderr) => {
  const outcome = await verbatim(
    "request",
    "example",
    ...args.map((arg) => (arg === "ATIF" ? fx.atif("fresh") : arg)),
  );

  expect(outcome.code).toBe(2);
  expect(outcome.stderr).toMatch(stderr);
});

test.each(FIRST_ERRORS)("two faults at once: %s", async (_name, args, stderr) => {
  const outcome = await verbatim(
    "request",
    ...args.map((arg) => (arg === "ATIF" ? fx.atif("fresh") : arg)),
  );

  expect(outcome.code).toBe(2);
  expect(outcome.stderr).toMatch(stderr);
});

// The library's refusal for a trajectory naming no model, with the flag that answers it added by the command.
test("a trajectory naming no model is refused with the flag that names one", async () => {
  const nameless = withoutFields((await readAtifFile(fx.atif("fresh"))).document, ["agent.model"]);
  const path = join(fx.work, "nameless.atif.jsonl");
  await writeFile(path, atifText(nameless));

  const outcome = await verbatim("request", "example", "--atif", path, "--turn", "x");

  expect(outcome.code).toBe(2);
  expect(outcome.stderr).toBe(
    "verbatim request: the trajectory names no model; pass --model <id>\n",
  );
});

// The example is installed, so a request with no profile in its cache would build one on first use; a wrong flag
// is refused before that. What a build creates is the tool's own root under the cache directory, so that root
// alone is read.
test("a wrong --as is refused before a profile is built: the cache stays empty", async () => {
  using cache = cacheScope();

  const outcome = await verbatim(
    "request",
    "example",
    "--atif",
    fx.atif("fresh"),
    "--turn",
    "x",
    "--as",
    "xml",
  );

  expect(outcome.code).toBe(2);
  expect(outcome.stderr).toMatch(
    /^verbatim request: option '--as <shape>' argument 'xml' is invalid/,
  );
  expect(existsSync(cache.root)).toBe(false);
});

// A live turn that exits non-zero is reported as the command always spelled it, under --check as under --live, and
// what the write dropped before it is listed first, as after a write that failed; with nothing dropped (fresh, the
// control) no such line. The example script refuses an empty turn text and exits 1, so an empty text is the
// planted failing turn.
test.each([
  ["--live", "fresh", []],
  ["--check", "fresh", []],
  ["--live", "after-compaction", [COMPACTION_COUNT]],
  ["--check", "after-compaction", [COMPACTION_COUNT]],
])(
  "a live turn that exits 1 is reported under the command's own label with %s on %s, after what the write dropped",
  async (flag, name, dropped) => {
    const outcome = await verbatim(
      "request",
      "example",
      "--atif",
      fx.atif(name),
      "--turn",
      "",
      "--drop-unsupported",
      flag,
    );
    const lines = outcome.stderr.split("\n");
    const failedAt = lines.findIndex((line) =>
      /^verbatim request: request --live: the user turn exited 1: .+$/.test(line),
    );
    const droppedAt = lines.findIndex((line) => line.startsWith("verbatim request: dropped "));

    expect(outcome.code).toBe(2);
    expect(outcome.stdout).toBe("");
    expect(failedAt).toBeGreaterThanOrEqual(0);
    expect(droppedPaths(outcome.stderr)).toEqual(dropped);
    expect(dropped.length === 0 ? droppedAt : droppedAt < failedAt).toBe(
      dropped.length === 0 ? -1 : true,
    );
  },
);

// The same error from `request`: --model passes over the model lookup, and the settings then read the trajectory's
// recorded cwd (recordedCwd) before any root resolves, so a document with no trajectory exits 1 with the shared
// message through the one command runner.
test("request on a document with no trajectory exits 1 with the unwritable message, --model given", async () => {
  const given = (await readAtifFile(fx.atif("fresh"))).document;
  const path = join(fx.work, "request-no-trajectory.atif.jsonl");
  await writeFile(path, atifText({ ...given, trajectories: [] }));

  const expected =
    "verbatim request: verbatim cannot write the document: the document holds no trajectory\n";
  const outcome = await verbatim(
    "request",
    "example",
    "--atif",
    path,
    "--model",
    "m",
    "--turn",
    "hi",
  );
  expect([outcome.code, outcome.stdout, outcome.stderr]).toEqual([1, "", expected]);
  // A session record without a trajectory, and a turn the harness answers locally, reach the same refusal first.
  const sessionOnly = join(fx.work, "request-session-only.atif.jsonl");
  await writeFile(
    sessionOnly,
    atifText({
      ...given,
      sessions: [{ type: "session", session_id: "sess-only", session: {} }],
      trajectories: [],
    } as typeof given),
  );
  const local = await verbatim(
    "request",
    "example",
    "--atif",
    sessionOnly,
    "--model",
    "m",
    "--turn",
    "/help",
  );
  expect([local.code, local.stdout, local.stderr]).toEqual([1, "", expected]);
  // The document is judged before the roots the caller named are resolved: a workspace not there is the later
  // refusal, so the same document with --model and a missing workspace still exits 1 with the document's message.
  const missing = await verbatim(
    "request",
    "example",
    "--atif",
    path,
    "--model",
    "m",
    "--turn",
    "hi",
    "--workspace",
    join(fx.work, "missing-workspace"),
  );
  expect([missing.code, missing.stdout, missing.stderr]).toEqual([1, "", expected]);
});

// One rule across the two commands: the refusal prints the same lines under each command's label, exits 1 with
// nothing on stdout, and the hint names the one flag; `to` on the same document is the control for the wording. A
// live mode may add a notice line of its own, which is not the refusal's, so those are set aside.
test.for(MODES)(
  "request $way refuses a field the example's store cannot carry as `to` does: the same lines under its own label, exit 1, nothing printed",
  async ({ mode }) => {
    const atif = fx.atif("after-compaction");

    const control = await verbatim(
      "to",
      "example",
      "--atif",
      atif,
      "--home",
      join(fx.work, "home-request-refused"),
    );
    const outcome = await verbatim(
      "request",
      "example",
      "--atif",
      atif,
      "--turn",
      "Next.",
      ...mode,
    );

    expect(control.code).toBe(1);
    expect(refusedPaths(control.stderr)).toEqual([COMPACTION_COUNT]);
    expect(control.stderr).toEndWith(
      "verbatim to: verbatim refuses what the store, or the shape asked for, would not give back as given, and --drop-unsupported drops these fields and lists each dropped path\n",
    );
    expect([outcome.code, outcome.stdout]).toEqual([1, ""]);
    expect(ownLines(outcome.stderr)).toBe(
      ownLines(control.stderr).replaceAll("verbatim to:", "verbatim request:"),
    );
  },
);

// A document a drop leaves unwritable (the example refuses the compaction count first, then a root id that is not
// one path segment) is the input's fault on the write after the drop as on the first: exit 1 with the writer's
// message after the dropped line, under `request` as under `to --drop-unsupported` on the same file, the control.
test.for([
  { way: "plain", mode: [] },
  { way: "--check", mode: ["--check"] },
])(
  "request --drop-unsupported $way on a document the drop leaves unwritable exits 1 with the writer's message after the dropped line, as to does",
  async ({ way, mode }) => {
    const tag = way.replace(/\W+/g, "-");
    const path = await nestedRootFile(fx, "after-compaction", `after-drop-${tag}`);

    const control = await verbatim(
      "to",
      "example",
      "--atif",
      path,
      "--home",
      join(fx.work, `home-nested-after-drop-${tag}`),
      "--drop-unsupported",
    );
    const outcome = await verbatim(
      "request",
      "example",
      "--atif",
      path,
      "--turn",
      "Next.",
      "--drop-unsupported",
      ...mode,
    );

    expect([control.code, droppedPaths(control.stderr)]).toEqual([1, [COMPACTION_COUNT]]);
    expect([outcome.code, outcome.stdout]).toEqual([1, ""]);
    expect(ownLines(outcome.stderr)).toBe(
      ownLines(control.stderr).replaceAll("verbatim to:", "verbatim request:"),
    );
  },
);

// A real plug-in's own words in another provider's shape: claude-code's derived request carries keys of the
// Anthropic shape alone (cache_control among them) and headers of its provider (anthropic-beta), so `--as
// openai-chat` refuses them by path as `to` refuses a field, and --drop-unsupported drops and lists them, the chat
// body and head carrying none; the live request takes the same path through the same flag.
test("request claude-code --as openai-chat refuses the harness's own keys by path and, with --drop-unsupported, drops and lists them", async () => {
  // The profile under the model the foreign fixture names, the one a request on it reads.
  using cache = cacheScope();
  await writeProfile(cache.root, {
    ...fixtureProfile(claudeCodeHarness),
    model: "example-model",
  });

  const shell = { SHELL: "/bin/bash" };
  const turn = ["--atif", FOREIGN_ATIF, "--turn", "Next.", "--as", "openai-chat"];

  const refused = await verbatimWith(shell, "request", CLAUDE_CODE, ...turn);
  const dropped = await verbatimWith(shell, "request", CLAUDE_CODE, ...turn, "--drop-unsupported");

  expect([refused.code, refused.stdout]).toEqual([1, ""]);
  expect(refused.stderr).toMatch(
    /^verbatim request: the openai-chat shape has no place for .* of the request:\n/,
  );
  expect(refusedPaths(refused.stderr).length).toBeGreaterThan(0);
  expect(refused.stderr).toEndWith(
    "verbatim request: verbatim refuses what the store, or the shape asked for, would not give back as given, and --drop-unsupported drops these fields and lists each dropped path\n",
  );
  expect(dropped.code).toBe(0);
  expect(droppedPaths(dropped.stderr)).toEqual(refusedPaths(refused.stderr));
  expect(dropped.stdout).not.toContain("cache_control");
  expect(dropped.stdout).not.toContain("anthropic-beta");
  expect(JSON.parse(dropped.stdout)).toMatchObject({
    path: "/v1/chat/completions",
    body: { model: expect.any(String), messages: expect.any(Array) },
  });
});

// The example's own request names nothing beyond the neutral fields, so its live request respelled for chat
// carries the chat keys alone (its system prompt a system turn, its token limit max_completion_tokens, its tools
// under function); its head carries the API version header of its own provider, which the chat shape has no place
// for, so that one header is refused by path and, with the flag, dropped and listed, the rest of the head kept.
test(
  "request --live --as openai-chat prints the example's live request in the chat shape alone, its provider's one header refused by path and dropped under the flag",
  async () => {
    const line = ["request", "example", "--atif", fx.atif("fresh"), "--turn", "Next.", "--live"];
    const refused = await verbatim(...line, "--as", "openai-chat");
    const outcome = await verbatim(...line, "--as", "openai-chat", "--drop-unsupported");
    const printed = JSON.parse(outcome.stdout);
    const { body } = printed;

    expect([refused.code, refused.stdout]).toEqual([1, ""]);
    expect(refusedPaths(refused.stderr)).toEqual(['headers["anthropic-version"]']);
    expect([outcome.code, droppedPaths(outcome.stderr)]).toEqual([
      0,
      ['headers["anthropic-version"]'],
    ]);
    expect(printed).toMatchObject({
      path: "/v1/chat/completions",
      query: "",
      headers: { "content-type": "application/json" },
    });
    expect(Object.keys(body).sort()).toEqual([
      "max_completion_tokens",
      "messages",
      "model",
      "tools",
    ]);
    expect(body.max_completion_tokens).toBe(EXAMPLE_MAX_TOKENS);
    expect(body.messages[0]).toEqual({ role: "system", content: expect.any(String) });
    expect(body.messages.at(-1)).toEqual({ role: "user", content: "Next." });
    expect(body.tools).toEqual([
      {
        type: "function",
        function: {
          name: READ_FILE_TOOL.name,
          description: READ_FILE_TOOL.description,
          parameters: READ_FILE_TOOL.parameters,
        },
      },
    ]);
  },
  liveTurnsCap(2),
);

// The store's drops and the shape's are two lists under one flag: the with-image member's image is the store's
// (claude-code keeps an image by its blob alone), and the chat shape has its own; the store's path prints once,
// before the shape's lines, and the body is the chat shape's.
test("request claude-code --as openai-chat --drop-unsupported lists the store's drop once, before the shape's, and prints the chat body", async () => {
  using cache = cacheScope();
  await writeProfile(cache.root, fixtureProfile(claudeCodeHarness));

  const outcome = await verbatimWith(
    { SHELL: "/bin/bash" },
    "request",
    CLAUDE_CODE,
    "--atif",
    fx.atif("with-image"),
    "--turn",
    "Describe its color.",
    "--as",
    "openai-chat",
    "--drop-unsupported",
  );
  const paths = droppedPaths(outcome.stderr);
  const { body } = JSON.parse(outcome.stdout);

  const stores = paths.filter((path) => path.startsWith("steps["));

  expect(outcome.code).toBe(0);
  expect(stores.filter((path) => path === IMAGE_OUTPUT)).toEqual([IMAGE_OUTPUT]);
  expect(paths.slice(0, stores.length)).toEqual(stores);
  expect(paths.length).toBeGreaterThan(stores.length);
  expect(Object.keys(body)).not.toContain("system");
  expect(body.max_completion_tokens).toEqual(expect.any(Number));
});

// With no --workspace, the write a derived request learns its document by is judged against the trajectory's own
// cwd, as `to` judges it: the foreign fixture records one claude-code carries, so plain request derives it with no
// refusal and no hint, where a temp workspace would refuse its environment whole.
test("request claude-code on the foreign fixture with no --workspace derives it: exit 0, nothing dropped, no hint", async () => {
  // The profile under the model the foreign fixture names, the one a request on it reads.
  using cache = cacheScope();
  await writeProfile(cache.root, {
    ...fixtureProfile(claudeCodeHarness),
    model: "example-model",
  });

  const outcome = await verbatimWith(
    { SHELL: "/bin/bash" },
    "request",
    CLAUDE_CODE,
    "--atif",
    FOREIGN_ATIF,
    "--turn",
    "Next.",
  );

  expect([outcome.code, droppedPaths(outcome.stderr)]).toEqual([0, []]);
  expect(outcome.stderr).not.toContain("--drop-unsupported");
  expect(JSON.parse(outcome.stdout).messages.length).toBeGreaterThan(0);
});

// A placement naming something the harness would start outside the process refuses the derive as a usage fault:
// one line naming the file and key, exit 2, nothing printed; the hint names the flags a live run cannot take beside
// --live, --date here, and leaves the run to the harness.
test("request refuses a home settings hook by file and key with exit 2, the hint naming --date beside --live", async () => {
  using cache = cacheScope();
  await writeProfile(cache.root, { ...fixtureProfile(claudeCodeHarness), model: "example-model" });
  const home = join(fx.work, "home-hooked");
  await mkdir(home, { recursive: true });
  await writeFile(
    join(home, "settings.json"),
    JSON.stringify({
      hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo context" }] }] },
    }),
  );

  const outcome = await verbatimWith(
    { SHELL: "/bin/bash" },
    "request",
    CLAUDE_CODE,
    "--atif",
    FOREIGN_ATIF,
    "--turn",
    "Next.",
    "--home",
    home,
    "--date",
    "2026-01-02",
  );

  const effect = "whose hook's output leads the environment message (a command hook measured)";
  const rule = "the derive starts no hook outside the process (GAPS settings-files)";
  const hint = "run with --live, without --date, which leaves it to the harness";
  expect([outcome.code, outcome.stdout]).toEqual([2, ""]);
  expect(ownLines(outcome.stderr)).toBe(
    `verbatim request: ${join(home, "settings.json")} sets hooks.SessionStart, ${effect}; ${rule}; ${hint}\n`,
  );
});

// A real plug-in: claude-code's store carries an image only by its blob, so the with-image member's URI-only tool
// output is among what its writer refuses, `to` on the same document being the control for the list; its fixture
// profile is exact, so with the flag the derive runs from the document the writer keeps: the three texts under
// their own steps, the call gone with its emptied output, no image anywhere.
test(
  "request claude-code on the with-image member refuses the image's path as `to` does, and --drop-unsupported derives from what the writer keeps",
  async () => {
    using cache = cacheScope();
    await writeProfile(cache.root, fixtureProfile(claudeCodeHarness));

    const atif = fx.atif("with-image");
    const turn = ["--atif", atif, "--turn", "Describe its color."];
    // The fixture profile fills a shell slot from SHELL, which the launcher inherits as the host has it, empty
    // included, so the derive is given one.
    const shell = { SHELL: "/bin/bash" };

    const control = await verbatim(
      "to",
      CLAUDE_CODE,
      "--atif",
      atif,
      "--home",
      join(fx.work, "h-cc"),
    );
    const refused = await verbatimWith(shell, "request", CLAUDE_CODE, ...turn);
    const dropped = await verbatimWith(
      shell,
      "request",
      CLAUDE_CODE,
      ...turn,
      "--drop-unsupported",
    );

    expect(control.code).toBe(1);
    expect(refusedPaths(control.stderr)).toContain(IMAGE_OUTPUT);
    expect([refused.code, refused.stdout]).toEqual([1, ""]);
    expect(refusedPaths(refused.stderr)).toEqual(refusedPaths(control.stderr));
    expect(refused.stderr).toEndWith(
      "verbatim request: verbatim refuses what the store, or the shape asked for, would not give back as given, and --drop-unsupported drops these fields and lists each dropped path\n",
    );
    expect([dropped.code, dropped.stderr.includes("verbatim request: dropped")]).toEqual([0, true]);
    expect(droppedPaths(dropped.stderr)).toEqual(refusedPaths(control.stderr));
    const messages = JSON.parse(dropped.stdout).messages as {
      parts: { type: string; text?: string }[];
      origin: { from: string; step?: number };
    }[];
    const stepped = messages.filter((message) => message.origin.from === "step");
    expect(stepped.map((message) => [message.origin.step, message.parts[0]?.text])).toEqual([
      [1, "What is in dot.png?"],
      [2, "Looking at it."],
      [3, "A single dot."],
    ]);
    expect(messages.flatMap((message) => message.parts.map((part) => part.type))).toEqual(
      messages.flatMap((message) => message.parts.map(() => "text")),
    );
  },
  CLI_CAP,
);

// opencode's store drops a system step without a compaction and its derive refuses a compaction turn whose history
// ends on a completed compaction, by that step's path: the printed refusal names the caller's step, steps[3], after
// the dropped line that names steps[2]; a path on the written document would send the reader to the step that was
// dropped.
test("request --drop-unsupported prints a derive refusal's path on the caller's document, after the dropped line", async () => {
  using cache = cacheScope();
  await writeProfile(cache.root, OPENCODE_PROFILE);

  const atif = join(fx.work, "request-ended.atif.jsonl");
  await writeFile(
    atif,
    atifText(
      endedDocument([
        {
          source: "system",
          start_time: "2026-01-02T10:00:05.000Z",
          content: [{ type: "text", text: "note" }],
        },
      ]),
    ),
  );

  const outcome = await verbatim(
    "request",
    OPENCODE,
    "--atif",
    atif,
    "--compact",
    "--drop-unsupported",
  );

  expect([outcome.code, outcome.stdout]).toEqual([1, ""]);
  expect(droppedPaths(outcome.stderr)).toEqual(["steps[2]"]);
  const [dropped, refused, ...rest] = ownLines(outcome.stderr).split("\n");
  expect(dropped).toStartWith("verbatim request: dropped steps[2]: ");
  expect(refused).toStartWith("verbatim request: opencode cannot write steps[3]: ");
  expect(rest).toEqual([""]);
});

// The refusal is the placement's, before a profile is built (through a sandbox, when the cache lacks it) or a fence
// picked, so every mode ends the same way on an empty cache: exit 2, the one line naming the workspace and the
// repository above it, and the cache still empty.
test("a workspace inside a repository is refused by name in every mode, before a profile is built or a fence runs: the cache stays empty", async () => {
  const repository = join(fx.work, "repository");
  const inside = join(repository, "packages", "inside");
  await mkdir(join(repository, ".git"), { recursive: true });
  await mkdir(inside, { recursive: true });
  const line = `verbatim request: the workspace ${await realpath(inside)} is inside the repository at ${await realpath(repository)}, which the fence does not carry: name a workspace that is a repository or stands in none\n`;

  for (const { mode } of MODES) {
    using cache = mkdtempDisposableSync(join(tmpdir(), "verbatim-request-cache-"));
    const outcome = await verbatimWith(
      { XDG_CACHE_HOME: cache.path },
      "request",
      "example",
      "--atif",
      fx.atif("fresh"),
      "--turn",
      "Next.",
      "--workspace",
      inside,
      ...mode,
    );

    expect({ ...outcome, stderr: ownLines(outcome.stderr) }).toEqual({
      code: 2,
      stdout: "",
      stderr: line,
    });
    expect(existsSync(join(cache.path, "verbatim"))).toBe(false);
  }
});

// What a live run's harness wrote went with the sandbox, so a store measurement had nothing to read. The kept
// directory is the harness home the store laid the session under, as the harness left it after the turn: the
// store's own listing finds the session there, `from` reads it back with the turn and the reply appended, and its
// home note names the sandbox home, which is gone. The run without the flag is the control for what the flag
// changes on the wire: nothing.
test(
  "request --live --keep-session keeps the session as the harness left it, a home the store lists and `from` reads with the turn and the reply appended, the sandbox gone, and prints what --live prints",
  async () => {
    const kept = join(fx.work, "kept-cli");
    const turn = ["--atif", fx.atif("fresh"), "--turn", "Next.", "--as", "wire", "--live"];
    const plain = await verbatim("request", "example", ...turn);
    const keeping = await verbatim("request", "example", ...turn, "--keep-session", kept);
    const read = await verbatim("from", "example", "--home", kept);

    expect(plain.code).toBe(0);
    expect([keeping.code, keeping.stdout]).toEqual([0, plain.stdout]);
    expect(read.code).toBe(0);
    const fresh = rootTrajectory((await readAtifFile(fx.atif("fresh"))).document).steps;
    const steps = rootTrajectory(parseAtifV2(read.stdout).document).steps;
    expect(steps.slice(0, fresh.length).map((step) => step.content)).toEqual(
      fresh.map((step) => step.content),
    );
    expect(steps.slice(fresh.length).map((step) => [step.source, step.content?.[0]])).toEqual([
      ["user", { type: "text", text: "Next." }],
      ["agent", { type: "text", text: SUMMARY_TURN.text }],
    ]);
    const [file, ...more] = exampleHarness.session.files(kept, "probe-fresh");
    if (file === undefined) throw new Error("the store lists no session under the kept directory");
    expect(more).toEqual([]);
    const note = splitSessionFile(await readFile(file, "utf8"), file);
    expect(isPresent(note.home)).toBe(false);
  },
  liveTurnsCap(2),
);

// The derived request's two histories (README, `request --history`): the real binary opens the written session at
// the turn, so a live run and a check give the resumed history alone and refuse the other by name; the example
// frames nothing per turn, so its continuous derive is its resumed one but for the marker its one process run
// sends, read off the process body, mapped alike; a plug-in that derives the resumed history alone refuses by its
// own why before anything is read; a history outside the two is commander's choices error.
test(
  "--history continuous is refused by name with --live and --check, derived from the process body and mapped without them, refused by a plug-in's why where it derives the resumed history alone, and an unknown history is a usage error",
  async () => {
    const turn = ["request", "example", "--atif", fx.atif("long"), "--turn", "Next."];
    const continuous = [...turn, "--history", "continuous"];
    const checked = await verbatim(...continuous, "--check");
    const live = await verbatim(...continuous, "--live");
    const derived = await verbatim(...continuous);
    const resumed = await verbatim(...turn, "--history", "resumed");
    const mapped = await verbatim(...continuous, "--map");
    const resumedMap = await verbatim(...turn, "--map");
    const refused = await verbatim(
      "request",
      "codex@0.179.0",
      "--atif",
      fx.atif("long"),
      "--turn",
      "Next.",
      "--history",
      "continuous",
    );
    const unknown = await verbatim(...turn, "--history", "bogus");
    const refusedLive = await verbatim(
      "request",
      "codex@0.179.0",
      "--atif",
      fx.atif("long"),
      "--turn",
      "Next.",
      "--history",
      "continuous",
      "--live",
    );

    for (const outcome of [checked, live]) {
      expect(outcome.code).toBe(2);
      expect(outcome.stderr).toBe(
        "verbatim request: the continuous history has no live request: the real binary opens the written session at the turn, so a live run and a check give the resumed history alone; derive it without --live and --check\n",
      );
    }
    // A plug-in that derives the resumed history alone says so first, under --live too, where the live constraint's
    // way out (derive it) would meet the same refusal.
    expect(refusedLive.code).toBe(2);
    expect(refusedLive.stderr).toMatch(
      /^verbatim request: codex derives the resumed history alone: no build has driven one continuous process/,
    );
    expect(derived.code).toBe(0);
    const { params, ...continuousRest } = JSON.parse(derived.stdout) as {
      readonly params: { readonly extras?: unknown } & Record<string, unknown>;
    };
    const { extras, ...continuousParams } = params;
    expect(extras).toEqual({ metadata: { user_id: TURNS_MODE } });
    expect({ ...continuousRest, params: continuousParams }).toEqual(JSON.parse(resumed.stdout));
    expect(mapped.code).toBe(0);
    expect(mapped.stdout).toBe(resumedMap.stdout);
    expect(mapped.stdout).toContain("the turn");
    expect(refused.code).toBe(2);
    expect(refused.stderr).toMatch(
      /^verbatim request: codex derives the resumed history alone: no build has driven one continuous process/,
    );
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain(
      "option '--history <history>' argument 'bogus' is invalid. Allowed choices are resumed, continuous.",
    );
  },
  CLI_CAP,
);

// The hint follows the history whose rows are open, the one that ran: a session claude-code itself wrote runs under
// the resumed history whatever was asked, so asked continuous and refused by a resumed row it is pointed at --live
// without the history flag, which a live run refuses; "run under --history resumed" would meet the same row.
test(
  "a session the harness wrote asked under --history continuous and refused by a resumed row is pointed at --live without the flag, not at the resumed history",
  async () => {
    const root = cacheRoot(process.env);
    const exact = { ...fixtureProfile(claudeCodeHarness), model: "example-model" };
    const { gaps, ...fields } = omit(exact, ["derived_exact"]);
    await writeProfile(
      root,
      profileOf(fields, {
        ...gaps,
        open: [{ kind: "messages", note: "placed user turn 2: differs", history: "resumed" }],
      }),
    );
    try {
      const home = join(fx.work, "written-home");
      await beforeCompaction(home);
      const written = await sessionDocumentOf(
        await from({ harness: { name: "claude-code" }, home, id: SESSION_ID }),
      );
      const atif = join(fx.work, "written.atif.jsonl");
      await writeAtifFile(atif, written.trajectory, written.blobs);
      // The fixture's tree copied out of the repository: a workspace inside one is refused by name.
      const tree = join(fx.work, "written-tree");
      cpSync(FULL_TREE, tree, { recursive: true });

      // No binary is installed here, so the reference names the fixture profile's version.
      const refused = await verbatimWith(
        { SHELL: "/bin/bash" },
        "request",
        printHarnessRef(exact.harness),
        "--atif",
        atif,
        "--turn",
        "Next.",
        "--home",
        home,
        "--workspace",
        tree,
        "--history",
        "continuous",
      );

      expect(refused.code).toBe(2);
      expect(refused.stderr).toBe(
        `verbatim request: the derived request under the resumed history is off for ${printHarnessRef(exact.harness)}: open gaps messages (messages: placed user turn 2: differs); run with --live, without --history continuous\n`,
      );
    } finally {
      await writeProfile(root, exact);
    }
  },
  CLI_CAP,
);

/** The antigravity fixture profile in the cache, and a line of `request` on an ATIF written from `conversation` under a home and a workspace laid apart, with `rest` after `--history continuous`. */
async function antigravityLine(
  name: string,
  conversation: Conversation,
  ...rest: string[]
): Promise<{ readonly code: number | null; readonly stderr: string }> {
  const profile = fixtureProfile(antigravityHarness);
  await writeProfile(cacheRoot(process.env), profile);
  const home = join(fx.work, `${name}-home`);
  const workspace = join(fx.work, `${name}-workspace`);
  await mkdir(home, { recursive: true });
  await mkdir(workspace, { recursive: true });
  const db = join(fx.work, `${name}.db`);
  writeConversation(db, conversation);
  const document = await readTrajectory(db);
  const atif = join(fx.work, `${name}.atif.jsonl`);
  await writeAtifFile(atif, document.trajectory, document.blobs);

  return verbatim(
    "request",
    printHarnessRef(profile.harness),
    "--atif",
    atif,
    "--home",
    home,
    "--user-home",
    home,
    "--workspace",
    workspace,
    "--history",
    "continuous",
    ...rest,
  );
}

// A plug-in's own refusal points at a live run, which the line's flags refuse beside it (--history continuous,
// ContinuousLiveError; --date, commander's conflict), so the CLI names them after the advice as it does for the
// typed refusals; the derive spells the resumed history beside the live run for a compaction it cannot derive.
test(
  "a plug-in's refusal pointing at --live names the flags to leave behind: --history continuous, and --date beside it",
  async () => {
    const refusal =
      "verbatim request: the continuous history is measured on one process fed plain turns, never a compaction, so run under --history resumed, or run with --live";
    const compacted = await antigravityLine(
      "continuous-compact",
      readFixture(CONVERSATION),
      "--compact",
    );
    expect(compacted.code).toBe(2);
    expect(compacted.stderr).toBe(`${refusal}, without --history continuous\n`);

    const dated = await antigravityLine(
      "continuous-compact-dated",
      readFixture(CONVERSATION),
      "--compact",
      "--date",
      "2026-02-03",
    );
    expect(dated.code).toBe(2);
    expect(dated.stderr).toBe(`${refusal}, without --date and --history continuous\n`);
  },
  CLI_CAP,
);

// The flags are named on a document fault's advice too, and the fault keeps its class: its exit code stays the
// document's (1, where a refusal exits 2) and its path the caller's.
test(
  "a document fault pointing at --live keeps its exit code and path with the flags named after its advice",
  async () => {
    const twoImages = await antigravityLine(
      "continuous-two-images",
      withMediaResult(readFixture(CONVERSATION), [imageEntry(), imageEntry()]),
      "--turn",
      "Next.",
    );
    // The record's path on the caller's document, the action holding the result, as the derive's own refusal names it.
    const at = fieldPath("steps", 1, "actions", 0, ...RECORD_KEYS, "payload", "generic", "result");

    expect(twoImages.code).toBe(1);
    expect(twoImages.stderr).toBe(
      `verbatim request: antigravity cannot write ${at}.media: the result step carries 2 media entries (image/png, image/png), and agy's replay is measured for one image alone; run with --live, without --history continuous\n`,
    );
  },
  CLI_CAP,
);
// A workspace file linking out of the workspace: this host's derive follows the link, so the fenced live run must
// see the target too, which the launch declares and the fence binds read-only at its real place (GAPS symlink-out).
// The claim is the workspace's own path, where the link's target stands on this host as the harness has it.
test("--check on a workspace whose AGENTS.md links out of it, claimed at its own path: the derived prompt carries the target's text and the check is empty, or is refused naming the claim and every fence's failure", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-linked-agents-"));
  const root = await realpath(scratch.path);
  const workspace = join(root, "checkout");
  await mkdir(workspace);
  await writeFile(join(root, "shared.md"), "Answer in one line.\n");
  await symlink(join("..", "shared.md"), join(workspace, "AGENTS.md"));
  // An explicit --workspace is bound at the claim under the run's upper, so the measurement asks for the overlay.
  const claiming = await measuredClaim(workspace, await exampleBinary(), {
    kind: "overlay",
    lower: workspace,
  });
  const flags = ["--atif", fx.atif("fresh"), "--turn", "Next.", "--workspace", workspace];

  const check = await verbatim("request", "example", ...flags, "--check");
  const derived = await verbatim("request", "example", ...flags, "--as", "wire");

  expect(JSON.parse(derived.stdout).system).toContain("Answer in one line.");
  if (!claiming.placed) {
    expect(check.code).toBe(2);
    expect(check.stderr).toContain(`no fence shows the workspace at ${workspace}: `);
    return;
  }

  expect(check).toMatchObject({ code: 0, stdout: "" });
  // The fenced run itself quotes the target through the bind the launch declared: the check derives against the
  // sandbox's placement, so a link lost on both fenced sides would still read as an empty check.
  const live = await verbatim("request", "example", ...flags, "--as", "wire", "--live");
  expect(JSON.parse(live.stdout).system).toContain("Answer in one line.");
});
