// Each slot rule on hand-written prompts: a rule that marked a word inside a longer one, marked a word of prose that
// spells a short value where the harness never printed the slot, missed a value, filled the wrong slot, or named a
// value the machine does not have would make the derived prompt differ from the live one with nothing in the
// two-run diff to show it.
import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync } from "node:fs";
import { platform, release, tmpdir, type } from "node:os";
import { join } from "node:path";
import { harness as opencode } from "../../../src/harnesses/opencode/harness/harness.ts";
import {
  fillProfile,
  fillPrompt,
  fillSlots,
  findSlots,
  localDate,
  markMeasured,
  profileSlots,
  type SlotInputs,
  type SlotRenderer,
  type SlotValues,
  slotsMarkedIn,
  slotValues,
} from "../../../src/profile/measure/slots.ts";
import type { SlotName, SlotSite } from "../../../src/profile/store/records.ts";
import type { JsonObject } from "../../../src/shared/json.ts";
import { fixtureProfile } from "../../helpers/profile/fixtures.ts";

const INPUTS: SlotInputs = {
  workspace: "/tmp/probe/work",
  tree: "/tmp/probe/work",
  home: "/tmp/probe/home",
  model: "probe-model-7",
  date: "2026-01-02",
  tokenBudget: 190000,
  env: { SHELL: "/bin/zsh" },
};
const VALUES: SlotValues = {
  cwd: "/tmp/probe/work",
  home: "/tmp/probe/home",
  model: "probe-model-7",
  date: "2026-01-02",
  os: "linux",
  "os-version": "Linux 6.6.0-example",
  shell: "zsh",
  git: "false",
  "token-budget": "190000",
  timezone: "Europe/Paris",
};
// The specimen: the opencode profile fixture's prompt, whose git line the harness prints as `no`, and a sentence of
// its edit tool's description, where `no` is a word.
const OPENCODE_PROMPT = fixtureProfile(opencode).prompt;
const OPENCODE_PROSE = "If there is no exact match, the edit fails.";
const OPENCODE_VALUES: SlotValues = {
  cwd: "/tmp/probe/work",
  home: "/tmp/probe/home",
  model: "probe-model-7",
  date: "2026-12-27",
  os: "linux",
  git: "false",
};
const EMPTY_FIRST_TURN = {
  blocks_before: [],
  text: { prefix: "", suffix: "" },
  blocks_after: [],
};
const MEASURED = {
  prompt: {
    text: "cwd {cwd}",
    slots: ["cwd"] as SlotName[],
    unstable: [] as { start: number; end: number }[],
  },
  tools: [{ type: "function" as const, name: "read", description: "under {cwd}" }],
  wrapping: {
    first_turn: {
      blocks_before: [{ type: "text" as const, text: "<env>{os}</env>" }],
      text: { prefix: "", suffix: "" },
      blocks_after: [],
    },
    tool_result: { prefix: "", suffix: "" },
    compaction_prompt: "",
  },
  request: {
    turn: { model: "{model}", messages: [{ content: [{ text: "on {date}" }] }] },
    compact: { system: "{home}" },
  },
};

const FOUND: readonly [name: string, text: string, marked: string, slots: SlotName[]][] = [
  ["cwd", "Working directory: /tmp/probe/work", "Working directory: {cwd}", ["cwd"]],
  [
    "home",
    "Memory lives in /tmp/probe/home/memory.md",
    "Memory lives in {home}/memory.md",
    ["home"],
  ],
  ["model", "You are powered by probe-model-7.", "You are powered by {model}.", ["model"]],
  ["date", "Today's date is 2026-01-02.", "Today's date is {date}.", ["date"]],
  ["os", "Platform: linux", "Platform: {os}", ["os"]],
  ["os-version", "OS Version: Linux 6.6.0-example", "OS Version: {os-version}", ["os-version"]],
  ["shell", "Shell: zsh", "Shell: {shell}", ["shell"]],
  ["git", "Is a git repository: false", "Is a git repository: {git}", ["git"]],
  [
    "token-budget",
    "<budget>190000 tokens left</budget>",
    "<budget>{token-budget} tokens left</budget>",
    ["token-budget"],
  ],
  ["timezone", "Zone: Europe/Paris", "Zone: {timezone}", ["timezone"]],
  [
    "a value inside a longer word is left alone",
    "linuxbrew keeps linux tools in /tmp/probe/work2",
    "linuxbrew keeps {os} tools in /tmp/probe/work2",
    ["os"],
  ],
  [
    "the home that prefixes a path under it, and the workspace beside it",
    "cwd /tmp/probe/work, home /tmp/probe/home, skill /tmp/probe/home/skills/a.md",
    "cwd {cwd}, home {home}, skill {home}/skills/a.md",
    ["cwd", "home"],
  ],
  ["a prompt with no slot value", "Be concise.", "Be concise.", []],
];

test.each(FOUND)("finds %s", (_name, text, marked, slots) => {
  const found = findSlots(text, VALUES);

  expect(found).toEqual({ text: marked, slots });
  expect(fillSlots(found, VALUES)).toBe(text);
});

test("the rules name the values from the inputs, and a slot with no value is absent", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-slots-"));

  expect(slotValues(INPUTS)).toEqual({
    ...VALUES,
    os: platform(),
    "os-version": `${type()} ${release()}`,
    timezone: expect.any(String),
  });
  expect(
    slotValues({
      ...INPUTS,
      workspace: scratch.path,
      tree: scratch.path,
      env: {},
      tokenBudget: undefined,
    }),
  ).toEqual({
    cwd: scratch.path,
    home: "/tmp/probe/home",
    model: "probe-model-7",
    date: "2026-01-02",
    os: platform(),
    "os-version": `${type()} ${release()}`,
    git: "false",
    timezone: expect.any(String),
  });
});

test("the git slot answers as the harnesses' own git call does: true in a repository, a ~ in its configuration, and in a subdirectory of one; false for an empty .git directory, no .git, no git on PATH, and a GIT_DIR of the caller's alone", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-slots-"));
  const repository = join(scratch.path, "repository");
  const emptyGit = join(scratch.path, "empty-git");
  const plain = join(scratch.path, "plain");
  const withoutGit = join(scratch.path, "without-git");
  const env = { PATH: process.env.PATH };
  execFileSync("git", ["init", "-q", repository], { env });
  // A `~` git expands against HOME, and refuses to expand without one (git 2.56: "failed to expand user dir").
  execFileSync("git", ["config", "core.excludesFile", "~/example-ignore"], {
    cwd: repository,
    env,
  });
  mkdirSync(join(repository, "sub"));
  mkdirSync(join(emptyGit, ".git"), { recursive: true });
  mkdirSync(plain);
  mkdirSync(withoutGit);
  const git = (tree: string, environment: SlotInputs["env"] = env): string | undefined =>
    slotValues({ ...INPUTS, tree, env: environment }).git;

  expect(git(repository)).toBe("true");
  expect(git(join(repository, "sub"))).toBe("true");
  expect(git(emptyGit)).toBe("false");
  expect(git(plain)).toBe("false");
  expect(git(repository, { PATH: withoutGit })).toBe("false");
  expect(git(plain, { ...env, GIT_DIR: join(repository, ".git") })).toBe("false");

  // The caller's own environment, not the inputs', which the rule never passes on: a GIT_DIR there must not reach git.
  const inherited = process.env.GIT_DIR;
  process.env.GIT_DIR = join(repository, ".git");
  try {
    expect(git(plain)).toBe("false");
  } finally {
    if (inherited === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = inherited;
  }
});

test("filling a slot the request has no value for refuses, naming the rule", () => {
  const prompt = { text: "Shell: {shell}", slots: ["shell"] as const };

  expect(() => fillSlots(prompt, {})).toThrow(
    "no value for the shell slot: the login shell's name",
  );
});

test("a value equal to another slot's marker name is not read inside that marker", () => {
  const found = findSlots("cwd /tmp/probe/work and the word cwd", {
    cwd: "/tmp/probe/work",
    model: "cwd",
  });

  expect(found).toEqual({ text: "{model} {cwd} and the word {model}", slots: ["cwd", "model"] });
});

// A stand-in for a harness's sites: the date as a calendar day, the git state as yes or no after the label
// `before`, the shell never printed, everything else as the value wherever it stands.
function sitesWith(before: string): SlotRenderer {
  return (name: SlotName, value: string): readonly SlotSite[] => {
    if (name === "date") return [{ before: "", text: "Sun Dec 27 2026" }];
    if (name === "shell") return [];
    if (name !== "git") return [{ before: "", text: value }];

    return [{ before, text: value === "true" ? "yes" : "no" }];
  };
}

// A harness that prints the workspace twice: as the path, and as the folder name it derives from the path.
const twoSpellings: SlotRenderer = (name, value) =>
  name === "cwd"
    ? [
        { before: "", text: value },
        { before: "projects/", text: value.replaceAll("/", "-"), form: "slug" },
      ]
    : [{ before: "", text: value }];

test("a second spelling of one slot is marked under its form and filled back as that spelling", () => {
  const text = "cwd /tmp/probe/work; memory under /tmp/probe/home/projects/-tmp-probe-work/memory/";
  const values = { cwd: "/tmp/probe/work", home: "/tmp/probe/home" };

  const found = findSlots(text, values, twoSpellings);

  expect(found).toEqual({
    text: "cwd {cwd}; memory under {home}/projects/{cwd:slug}/memory/",
    slots: ["cwd", "home"],
  });
  expect(fillSlots(found, values, twoSpellings)).toBe(text);
  expect(fillSlots(found, { cwd: "/srv/app", home: "/tmp/probe/home" }, twoSpellings)).toBe(
    "cwd /srv/app; memory under /tmp/probe/home/projects/-srv-app/memory/",
  );
  expect(() => findSlots("a literal {cwd:slug} here", values, twoSpellings)).toThrow(
    "the prompt contains the literal marker {cwd:slug}",
  );
  expect(slotsMarkedIn(found.text)).toEqual(["cwd", "home"]);
  // A renderer with no site for the form leaves nothing to fill the marker with, and the marker names the refusal.
  expect(() => fillSlots(found, values)).toThrow(
    "the prompt marks {cwd:slug}, a spelling of the cwd slot this harness never prints",
  );
});

test("a plug-in's spelling of a value is what the finder searches for and the filler writes", () => {
  const render = sitesWith("");
  const text = "Today's date: Sun Dec 27 2026\nIs directory a git repo: no";
  const values = { date: "2026-12-27", git: "false" };

  const found = findSlots(text, values, render);

  expect(found).toEqual({
    text: "Today's date: {date}\nIs directory a git repo: {git}",
    slots: ["date", "git"],
  });
  expect(fillSlots(found, values, render)).toBe(text);
  expect(fillSlots(found, values)).toBe("Today's date: 2026-12-27\nIs directory a git repo: false");
});

test("a slot the harness never prints is not searched for, so a tool's name that spells it stays; the control marks it", () => {
  const text = "Executes a given bash command in a shell.";
  const values = { shell: "bash" };

  expect(findSlots(text, values, sitesWith(""))).toEqual({ text, slots: [] });
  expect(findSlots(text, values)).toEqual({
    text: "Executes a given {shell} command in a shell.",
    slots: ["shell"],
  });
  expect(() => fillSlots({ text: "{shell}", slots: ["shell"] }, values, sitesWith(""))).toThrow(
    "the prompt marks the shell slot, which this harness never prints",
  );
});

test.each([
  {
    case: "with the git line's label as its site, the one `no` the harness printed is marked and the word in the prose stays",
    before: "Is directory a git repo: ",
    marked: `${OPENCODE_PROMPT.text}\n\n${OPENCODE_PROSE}`,
  },
  {
    case: "with no site, the control: every bounded `no` is marked, the word in the prose included",
    before: "",
    marked: `${OPENCODE_PROMPT.text}\n\n${OPENCODE_PROSE.replace("no", "{git}")}`,
  },
])("$case", ({ before, marked }) => {
  const render = sitesWith(before);
  const prompt = { text: OPENCODE_PROMPT.text, slots: OPENCODE_PROMPT.slots };
  const live = `${fillSlots(prompt, OPENCODE_VALUES, render)}\n\n${OPENCODE_PROSE}`;

  const found = findSlots(live, OPENCODE_VALUES, render);

  expect(live).toContain("Is directory a git repo: no\n");
  expect(found).toEqual({ text: marked, slots: ["cwd", "home", "model", "date", "os", "git"] });
  expect(fillSlots(found, OPENCODE_VALUES, render)).toBe(live);
});

test("a slot key with no value is no slot: nothing is matched and nothing throws", () => {
  expect(findSlots("value is undefined", { cwd: undefined })).toEqual({
    text: "value is undefined",
    slots: [],
  });
});

test("an empty slot value is refused at the boundary rather than matched everywhere", () => {
  expect(() => findSlots("abc", { cwd: "" })).toThrow("the cwd slot has an empty value");
});

test("a value that contains a marker is not filled again", () => {
  const prompt = { text: "{cwd} {home}", slots: ["cwd", "home"] as const };

  expect(fillSlots(prompt, { cwd: "{home}", home: "/h" })).toBe("{home} /h");
});

test("fillPrompt fills around the unstable spans and moves them to the filled offsets", () => {
  const prompt = {
    text: "{cwd} id abc end {model}",
    slots: ["cwd", "model"] as const,
    unstable: [{ start: 9, end: 12 }],
  };

  expect(fillPrompt(prompt, { cwd: "/w", model: "probe-model-7" })).toEqual({
    text: "/w id abc end probe-model-7",
    unstable: [{ start: 6, end: 9 }],
  });
});

test("fillProfile keeps a property named __proto__ in a measured request body, as a provider body may carry one", () => {
  const extras = JSON.parse('{"__proto__": {"note": "{cwd}"}, "plain": "{cwd}"}') as JsonObject;
  const profile = { ...MEASURED, request: { turn: { extras }, compact: null } };

  const filled = fillProfile(profile, VALUES);

  expect(Object.keys(filled.request.turn.extras)).toEqual(["__proto__", "plain"]);
  expect(JSON.stringify(filled.request.turn.extras)).toBe(
    '{"__proto__":{"note":"/tmp/probe/work"},"plain":"/tmp/probe/work"}',
  );
});

test("an empty slot value, raw or rendered, is refused at fill as well as at find", () => {
  expect(() => fillSlots({ text: "{cwd}", slots: ["cwd"] }, { cwd: "" })).toThrow(
    "the cwd slot has an empty value",
  );
  expect(() =>
    fillSlots({ text: "{date}", slots: ["date"] }, { date: "2026-12-27" }, () => [
      { before: "", text: "" },
    ]),
  ).toThrow("the date slot has an empty value");
});

test("fillPrompt leaves a brace word for a slot the prompt does not list alone, span or no span", () => {
  const prompt = { text: "a {date} b", slots: ["cwd"] as const, unstable: [{ start: 2, end: 6 }] };

  expect(fillPrompt(prompt, { cwd: "/w" })).toEqual({
    text: "a {date} b",
    unstable: [{ start: 2, end: 6 }],
  });
});

test("fillPrompt refuses an unstable span that cuts through a marker", () => {
  const prompt = { text: "a {cwd} b", slots: ["cwd"] as const, unstable: [{ start: 2, end: 5 }] };

  expect(() => fillPrompt(prompt, { cwd: "/w" })).toThrow("an unstable span cuts the {cwd} marker");
});

test("a prompt that already holds a marker is refused rather than misfilled", () => {
  expect(() => findSlots("literal {cwd} here", VALUES)).toThrow("literal marker {cwd}");
});

// The day of one instant differs between zones a day apart, so the formatter takes the zone the harness ran in.
test("localDate prints the calendar day of an instant in a zone with two-digit month and day, this process's zone by default", () => {
  expect(localDate(new Date(2026, 0, 2, 23, 59))).toBe("2026-01-02");
  expect(localDate(new Date(2026, 11, 27))).toBe("2026-12-27");
  const instant = new Date("2026-01-02T20:00:00Z");
  expect(localDate(instant, "Pacific/Kiritimati")).toBe("2026-01-03");
  expect(localDate(instant, "Etc/GMT+12")).toBe("2026-01-02");
});

test("profileSlots is every slot marked in the prompt or anywhere in the measured fields, in rule order", () => {
  expect(profileSlots(MEASURED)).toEqual(["cwd", "home", "model", "date", "os"]);
  expect(
    profileSlots({
      ...MEASURED,
      tools: [],
      wrapping: { ...MEASURED.wrapping, first_turn: EMPTY_FIRST_TURN },
      request: { turn: {}, compact: null },
    }),
  ).toEqual(["cwd"]);
});

test("fillProfile fills every measured field, moves the prompt's spans, and leaves no slot to fill", () => {
  const spanned = {
    ...MEASURED,
    prompt: { ...MEASURED.prompt, text: "{cwd} id abc end", unstable: [{ start: 9, end: 12 }] },
  };

  const filled = fillProfile(spanned, VALUES);

  expect(filled.prompt).toEqual({
    text: "/tmp/probe/work id abc end",
    slots: [],
    unstable: [{ start: 19, end: 22 }],
  });
  expect(filled.tools).toEqual([
    { type: "function", name: "read", description: "under /tmp/probe/work" },
  ]);
  expect(filled.wrapping.first_turn.blocks_before).toEqual([
    { type: "text", text: "<env>linux</env>" },
  ]);
  expect(filled.request).toEqual({
    turn: { model: "probe-model-7", messages: [{ content: [{ text: "on 2026-01-02" }] }] },
    compact: { system: "/tmp/probe/home" },
  });
});

test("markMeasured marks every measured field in one pass, the prompt's text included", () => {
  const raw = {
    prompt: { text: "cwd /tmp/probe/work", slots: [] as SlotName[], unstable: [] },
    tools: [{ type: "function" as const, name: "read", description: "under /tmp/probe/work" }],
    wrapping: {
      ...MEASURED.wrapping,
      first_turn: {
        ...EMPTY_FIRST_TURN,
        blocks_before: [{ type: "text" as const, text: "<env>linux</env>" }],
      },
    },
    request: { turn: { model: "probe-model-7" }, compact: null },
  };

  const marked = markMeasured(raw, VALUES);

  expect(marked.prompt.text).toBe("cwd {cwd}");
  expect(marked.tools[0]?.description).toBe("under {cwd}");
  expect(marked.wrapping.first_turn.blocks_before[0]?.text).toBe("<env>{os}</env>");
  expect(marked.request.turn).toEqual({ model: "{model}" });
});

test("a measured string that already spells a marker is refused by its field path", () => {
  const raw = {
    ...MEASURED,
    prompt: { text: "plain", slots: [] as SlotName[], unstable: [] },
    request: { turn: {}, compact: null },
    wrapping: { ...MEASURED.wrapping, first_turn: EMPTY_FIRST_TURN },
  };

  expect(() => markMeasured(raw, VALUES)).toThrow(
    "tools[0].description contains the literal marker {cwd}",
  );
});
