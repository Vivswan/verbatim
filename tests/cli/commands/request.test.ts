// `request` is the product: a derived request that differs from what the harness sends, a --check that passes on
// a difference or prints on none, an inexact profile served as derived or refused under --check, where a plug-in
// author watches the remainder shrink, or a wrong --as shape would each hand a caller a request the harness never
// sends or hide the one it does. A --check difference that named no step, or a --map that placed a message at the
// wrong step, would send that author to the wrong part of the trajectory.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempDisposableSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAtifFile } from "../../../src/atif/v2/read.ts";
import { writeAtifV2 } from "../../../src/atif/v2/write.ts";
import { withoutFields } from "../../../src/harnesses/contract/records.ts";
import { unsupportedFields } from "../../../src/harnesses/example/session/write.ts";
import { LONG_STEPS } from "../../../src/profile/probe/suite/long.ts";
import { SUITE_TRAJECTORIES } from "../../../src/profile/probe/suite/trajectories.ts";
import {
  agentStep,
  document,
  toolAction,
  userStep,
} from "../../../src/profile/probe/suite/util.ts";
import { cacheRoot, profileOf } from "../../../src/profile/store/records.ts";
import { readProfile, writeProfile } from "../../../src/profile/store/store.ts";
import { BUILD_CAP } from "../../helpers/constants.ts";
import { droppedPaths } from "../../helpers/dropped.ts";
import type { SuiteFixture } from "../../helpers/profiles.ts";
import { exampleProfile } from "../../helpers/profiles.ts";
import { verbatim, verbatimWith } from "../app/run.ts";
import { fixture } from "./commands.ts";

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
];

// Two faults at once, and which the command names first: the line parses whole, in commander's order (a wrong value
// as it is read, then a required flag missing, then a conflict), before the action runs; the action checks the turn,
// which the parser cannot require, then settles the harness, and only then reads a file or a profile.
const FIRST_ERRORS: readonly [name: string, args: string[], stderr: RegExp][] = [
  [
    "a missing turn before an unknown harness",
    ["nope", "--atif", "ATIF"],
    /^verbatim request: one of --turn <text> or --compact is required/,
  ],
  [
    "a missing --atif before the --check and --live conflict",
    ["example", "--check", "--live"],
    /^verbatim request: required option '--atif <file>' not specified/,
  ],
  [
    "a wrong --isolate before a missing file",
    ["example", "--atif", "/nonexistent/missing.atif.jsonl", "--turn", "x", "--isolate", "bad"],
    /^verbatim request: option '--isolate <fence>' argument 'bad' is invalid\. Allowed choices are /,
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

let fx: SuiteFixture;

beforeAll(async () => {
  fx = await fixture();
}, BUILD_CAP);

afterAll(async () => {
  await fx[Symbol.asyncDispose]();
});

// A live turn runs on the session as the example's store carries it: the paths its writer refuses (after-compaction's
// count) are dropped and listed once on stderr, as `to --drop-unsupported` lists them, and --check judges the two
// on that one history; the derived request alone writes nothing and lists nothing.
test.each(SUITE_TRAJECTORIES.map((entry) => [entry.name, entry.trajectory] as const))(
  "%s: the derived wire body equals the live one, --check prints nothing with exit 0, and the live run lists what the example refuses, once",
  async (name, member) => {
    const refused = unsupportedFields(member).map((field) => field.path);
    const turn = ["--atif", fx.atif(name), "--turn", "Next."];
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
    );

    expect(derived).toMatchObject({ code: 0, stderr: "" });
    expect(live.code).toBe(0);
    expect(derived.stdout).toBe(live.stdout);
    expect(check).toMatchObject({ code: 0, stdout: "" });
    expect(compaction).toMatchObject({ code: 0, stdout: "" });
    expect([live, check, compaction].map((run) => droppedPaths(run.stderr))).toEqual([
      refused,
      refused,
      refused,
    ]);
  },
  60_000,
);

test("--date takes a calendar day, a leap day included; the example's prompt carries no date slot, so the body is the same", async () => {
  const turn = ["--atif", fx.atif("fresh"), "--turn", "Next.", "--as", "wire"];
  const dated = await verbatim("request", "example", ...turn, "--date", "2024-02-29");
  const undated = await verbatim("request", "example", ...turn);

  expect(dated.code).toBe(0);
  expect(dated.stdout).toBe(undated.stdout);
}, 60_000);

test("--check with a workspace holding an AGENTS.md derives against the placement the live turn ran in", async () => {
  const workspace = join(fx.work, "agents-workspace");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "AGENTS.md"), "Answer in one line.\n");

  const check = await verbatim(
    "request",
    "example",
    "--atif",
    fx.atif("fresh"),
    "--turn",
    "Next.",
    "--workspace",
    workspace,
    "--check",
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
    "--as",
    "wire",
  );

  expect(check).toMatchObject({ code: 0, stdout: "" });
  expect(JSON.parse(derived.stdout).system).toContain("Answer in one line.");
}, 60_000);

test("--home fills the home slot as given, and without it the harness home sits where the plug-in lays it under --os-home", async () => {
  const root = cacheRoot(process.env);
  const stored = await readProfile(root, { name: "example", version: "1.0.0" });
  const harnessHome = join(fx.work, "harness-home");
  const osHome = join(fx.work, "os-home");
  await mkdir(harnessHome, { recursive: true });
  await mkdir(osHome, { recursive: true });
  const { derived_exact: _exact, gaps, ...fields } = stored;
  await writeProfile(
    root,
    profileOf(
      {
        ...fields,
        prompt: {
          ...stored.prompt,
          text: `${stored.prompt.text} The home is {home}.`,
          slots: ["home"],
        },
      },
      { ...gaps, slots: [{ kind: "home", note: "the harness home path" }] },
    ),
  );
  try {
    const turn = ["request", "example", "--atif", fx.atif("fresh"), "--turn", "Next."];
    const named = await verbatim(...turn, "--home", harnessHome, "--os-home", osHome);
    const defaulted = await verbatim(...turn, "--os-home", osHome);

    expect(named.code).toBe(0);
    expect(JSON.parse(named.stdout).system[0].text).toContain(`The home is ${harnessHome}.`);
    expect(defaulted.code).toBe(0);
    expect(JSON.parse(defaulted.stdout).system[0].text).toContain(`The home is ${osHome}.`);
  } finally {
    await writeProfile(root, stored);
  }
}, 60_000);

test("a marker the document itself spells, in a turn or a tool result, survives derive, and --check agrees", async () => {
  const path = join(fx.work, "spelled.atif.jsonl");
  await writeFile(path, writeAtifV2(SPELLED));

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
}, 60_000);

test("a slot marked in a measured field the plug-in copies is filled for the request: the control for the fill", async () => {
  const root = cacheRoot(process.env);
  const stored = await readProfile(root, { name: "example", version: "1.0.0" });
  const workspace = join(fx.work, "control-workspace");
  await mkdir(workspace, { recursive: true });
  const { derived_exact: _exact, gaps, ...fields } = stored;
  await writeProfile(
    root,
    profileOf(
      {
        ...fields,
        prompt: {
          ...stored.prompt,
          text: `${stored.prompt.text} The workspace is {cwd}.`,
          slots: ["cwd"],
        },
      },
      { ...gaps, slots: [{ kind: "cwd", note: "the workspace path the session claims" }] },
    ),
  );
  try {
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
  } finally {
    await writeProfile(root, stored);
  }
});

test("--as neutral and --as anthropic print the same request in the two shapes; a slot value comes from the flags", async () => {
  const neutral = await verbatim(
    "request",
    "example",
    "--atif",
    fx.atif("fresh"),
    "--turn",
    "Next.",
    "--model",
    "other-model",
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
    "other-model",
  );

  expect(JSON.parse(neutral.stdout)).toMatchObject({
    model: "other-model",
    messages: expect.any(Array),
  });
  expect(JSON.parse(anthropic.stdout)).toMatchObject({ model: "other-model", max_tokens: 1024 });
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
  const named = new Set([...live.stdout.matchAll(/step (\d+)/g)].map((match) => match[1]));
  expect([...named].sort()).toEqual(LONG_STEPS.map((_step, index) => String(index + 1)).sort());
}, 60_000);

test("--map --live with a derive the plug-in refuses says so and maps the live request by its calls and its order: the turn placed nowhere", async () => {
  const root = cacheRoot(process.env);
  const exact = await readProfile(root, { name: "example", version: "1.0.0" });
  await writeProfile(root, { ...exact, request: { ...exact.request, compact: null } });
  try {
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
  } finally {
    await writeProfile(root, exact);
  }
}, 60_000);

test("--check with a planted difference in a message names the step beside it: the compaction prompt is the turn", async () => {
  const root = cacheRoot(process.env);
  const exact = await readProfile(root, { name: "example", version: "1.0.0" });
  await writeProfile(root, {
    ...exact,
    wrapping: { ...exact.wrapping, compaction_prompt: "Summarize everything." },
  });
  try {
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
      "--- messages[2].content (the turn)\tderived\n+++ messages[2].content (the turn)\tlive\n",
    );
    expect(check.stdout).toContain("-Summarize everything.");
  } finally {
    await writeProfile(root, exact);
  }
}, 30_000);

test("an inexact profile refuses the derived request, names the open gap kinds, and points at --live", async () => {
  const root = cacheRoot(process.env);
  const exact = await readProfile(root, { name: "example", version: "1.0.0" });
  await writeProfile(root, exampleProfile({ ...exact }, ["system", "tools"]));
  try {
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

    expect(derived.code).toBe(2);
    expect(derived.stderr).toBe(
      "verbatim request: the derived request is off for example@1.0.0: open gaps system, tools; run with --live\n",
    );
    expect(live.code).toBe(0);
  } finally {
    await writeProfile(root, exact);
  }
}, 30_000);

test("--check on a profile forced inexact still runs both paths and prints the remainder, exit 1, where plain request refuses", async () => {
  const root = cacheRoot(process.env);
  const exact = await readProfile(root, { name: "example", version: "1.0.0" });
  await writeProfile(
    root,
    exampleProfile(
      { ...exact, prompt: { ...exact.prompt, text: `${exact.prompt.text} Be brief.` } },
      ["system"],
    ),
  );
  try {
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
      "--- system (the profile's prompt)\tderived\n+++ system (the profile's prompt)\tlive\n",
    );
    expect(check.stdout).toContain("Be brief.");
    expect(derived.code).toBe(2);
    expect(derived.stderr).toContain("open gaps system; run with --live");
  } finally {
    await writeProfile(root, exact);
  }
}, 30_000);

test("a turn the harness answers with no model call: --live and --check refuse by name, and the derive refuses by name too, so the two agree", async () => {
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
}, 60_000);

test("--check with a derive that disagrees prints the wire diff, the prompt named beside it, and exits 1", async () => {
  const root = cacheRoot(process.env);
  const exact = await readProfile(root, { name: "example", version: "1.0.0" });
  await writeProfile(root, {
    ...exact,
    prompt: { ...exact.prompt, text: `${exact.prompt.text} Be brief.` },
  });
  try {
    const check = await verbatim(
      "request",
      "example",
      "--atif",
      fx.atif("fresh"),
      "--turn",
      "Next.",
      "--check",
    );

    expect(check.code).toBe(1);
    expect(check.stdout).toContain(
      "--- system (the profile's prompt)\tderived\n+++ system (the profile's prompt)\tlive\n",
    );
    expect(check.stdout).toContain("Be brief.");
  } finally {
    await writeProfile(root, exact);
  }
}, 30_000);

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
  const nameless = withoutFields(readAtifFile(fx.atif("fresh")).document, ["agent.model"]);
  const path = join(fx.work, "nameless.atif.jsonl");
  await writeFile(path, writeAtifV2(nameless));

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
  using cache = mkdtempDisposableSync(join(tmpdir(), "verbatim-request-cache-"));

  const outcome = await verbatimWith(
    { XDG_CACHE_HOME: cache.path },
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
  expect(existsSync(join(cache.path, "verbatim"))).toBe(false);
});

// A live turn that exits non-zero is reported as the command always spelled it, under --check as under --live, and
// what the write dropped before it is listed first, as after a write that failed; with nothing dropped (fresh, the
// control) no such line. The example script refuses an empty turn text and exits 1, so an empty text is the
// planted failing turn.
test.each([
  ["--live", "fresh", []],
  ["--check", "fresh", []],
  ["--live", "after-compaction", ["steps[7].compaction.tokens_before"]],
  ["--check", "after-compaction", ["steps[7].compaction.tokens_before"]],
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
  60_000,
);

// The same error from `request`: --model passes over the model lookup, and the derivation then asks for the root
// trajectory, so a document with no trajectory exits 1 with the shared message through the one command runner.
test("request on a document with no trajectory exits 1 with the unwritable message, --model given", async () => {
  const given = readAtifFile(fx.atif("fresh")).document;
  const path = join(fx.work, "request-no-trajectory.atif.jsonl");
  await writeFile(path, writeAtifV2({ ...given, trajectories: [] }));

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
    writeAtifV2({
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
});
