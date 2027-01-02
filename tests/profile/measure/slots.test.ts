// Each slot rule on hand-written prompts: a rule that marked a word inside a longer one, marked a word of prose that
// spells a short value where the harness never printed the slot, missed a value, filled the wrong slot, or named a
// value the machine does not have would make the derived prompt differ from the live one with nothing in the
// two-run diff to show it. A value equal to a literal the request carries (a tag name, an item type, a piece
// opening) marked away would lose the derive its boundary, with the build's own derivation, under the same value,
// none the wiser.
import { expect, onTestFinished, setDefaultTimeout, test, vi } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, symlinkSync, writeFileSync } from "node:fs";
import { platform, release, tmpdir, type } from "node:os";
import { join } from "node:path";
import { omit } from "es-toolkit";
import { outputFileSync } from "fs-extra/esm";
import { harness as antigravity } from "../../../src/harnesses/antigravity/harness/harness.ts";
import { harness as claudeCode } from "../../../src/harnesses/claude-code/harness/harness.ts";
import { shellLine, shellRule } from "../../../src/harnesses/claude-code/launch/shell.ts";
import { harness as codex } from "../../../src/harnesses/codex/harness/harness.ts";
import type { Harness, SlotProse } from "../../../src/harnesses/contract/harness/harness.ts";
import type { SlotInputs } from "../../../src/harnesses/contract/records/records.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { harness as opencode } from "../../../src/harnesses/opencode/harness/harness.ts";
import {
  fillProfile,
  fillPrompt,
  fillSlots,
  fillSpliced,
  fillText,
  findSlots,
  localDate,
  type MarkingValues,
  type MeasuredFields,
  markLive,
  markMeasured,
  profileSlots,
  rendererOf,
  rulesOf,
  SLOT_RULES,
  type SlotRenderer,
  type SlotRule,
  type SlotValues,
  slotIdentity,
  slotsMarkedIn,
  slotValues,
  undeclaredSiteGap,
  undeclaredSites,
  unmarkedPrintedSlots,
  unvaluedPrintedSlots,
} from "../../../src/profile/measure/slots.ts";
import type {
  LiveRequest,
  SlotName,
  SlotSite,
  TurnValues,
} from "../../../src/profile/store/records.ts";
import { memberNameOf } from "../../../src/profile/store/records.ts";
import type { JsonObject } from "../../../src/shared/json.ts";
import { tempRoot } from "../../../src/shared/temp.ts";
import { CHILD_CAP } from "../../helpers/host/constants.ts";
import { git, initRepository, scratchRepositories } from "../../helpers/host/git.ts";
import { censusNotes, markingOf, unpinned } from "../../helpers/profile/census.ts";
import { fixtureProfile } from "../../helpers/profile/fixtures.ts";

setDefaultTimeout(CHILD_CAP);

/** A live request of `body` under no query and `headers`, none by default. */
function live(body: JsonObject, headers: Record<string, string> = {}): LiveRequest {
  return { query: "", headers, body };
}

const INPUTS: SlotInputs = {
  workspace: "/tmp/probe/work",
  tree: "/tmp/probe/work",
  home: "/tmp/probe/home",
  userHome: "/tmp/probe",
  temp: "/tmp/probe/temp",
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
  "git-user": "Example User",
  worktree: "false",
  project: "/tmp/probe/work",
  "token-budget": "190000",
  timezone: "Europe/Paris",
  temp: "/tmp/probe/temp",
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
  temp: "/tmp/probe/temp",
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
    turn: live(
      { model: "{model}", messages: [{ content: [{ text: "on {date}" }] }] },
      {
        "x-example-home": "{home}",
      },
    ),
    compact: live({ system: "{home}" }),
    members: {},
    process: null,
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
  ["git-user", "Git user: Example User", "Git user: {git-user}", ["git-user"]],
  [
    "token-budget",
    "<budget>190000 tokens left</budget>",
    "<budget>{token-budget} tokens left</budget>",
    ["token-budget"],
  ],
  ["timezone", "Zone: Europe/Paris", "Zone: {timezone}", ["timezone"]],
  [
    "temp, the directory a harness prints before its own folder",
    "Prefer /tmp/probe/temp/opencode over generic system temporary",
    "Prefer {temp}/opencode over generic system temporary",
    ["temp"],
  ],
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
  // The host's own slots: node's platform name and kernel reading (no test host is Windows), and the zone TZ names,
  // which the runtime resolves at the call; the variable is this case's alone.
  onTestFinished(vi.unstubAllEnvs);
  vi.stubEnv("TZ", "Pacific/Auckland");
  const host = {
    os: platform(),
    "os-version": `${type()} ${release()}`,
    timezone: "Pacific/Auckland",
  };

  // An absent tree: git cannot run there, so the slot has no value.
  expect(slotValues({ ...INPUTS, tree: join(scratch.path, "absent") })).toEqual({
    ...VALUES,
    git: undefined,
    "git-user": undefined,
    ...host,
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
    git: "false",
    worktree: "false",
    project: scratch.path,
    temp: "/tmp/probe/temp",
    ...host,
  });
});

// Claude Code's own reading (GAPS claude-code `resume-announcements`): a linked worktree's subdirectory stored the
// flag, its main checkout and no repository did not; what git's discovery finds is the rule's, read from the files
// (src/git/repository.ts), so no git on PATH, no repository, and an empty .git read as none. A tree spelled through
// a link reads by its target, as git resolves the physical path.
test("the worktree slot is true under a linked worktree, its subdirectory included, and false under the main checkout, through a link to it, no repository, an empty .git, and no git on PATH", () => {
  using scratch = tempRoot("verbatim-slots-");
  const { repository, linked, plain, withoutGit, env } = scratchRepositories(scratch.path);
  const viaLink = join(scratch.path, "via-link");
  const emptyGit = join(scratch.path, "empty-git");
  symlinkSync(repository, viaLink);
  mkdirSync(join(emptyGit, ".git"), { recursive: true });
  const worktree = (tree: string, environment: SlotInputs["env"] = env): string | undefined =>
    slotValues({ ...INPUTS, tree, env: environment }).worktree;

  expect(worktree(linked)).toBe("true");
  expect(worktree(join(linked, "sub"))).toBe("true");
  expect(worktree(repository)).toBe("false");
  expect(worktree(join(repository, "sub"))).toBe("false");
  expect(worktree(viaLink)).toBe("false");
  expect(worktree(join(viaLink, "sub"))).toBe("false");
  expect(worktree(emptyGit)).toBe("false");
  expect(worktree(plain)).toBe("false");
  expect(worktree(join(scratch.path, "missing"))).toBe("false");
  expect(worktree(linked, { PATH: withoutGit })).toBe("false");
});

// The reminder prints `git config user.name`: the user-level file under the user home and the repository's own,
// the last winning, trimmed; none unset, empty, outside a repository, or with no git on PATH (GAPS claude-code
// `git-user`). The same files reach the fence from a caller's home, so the slot reads inside it what it reads here.
test("the git-user slot is the configured name under the user home, the repository's own over it, trimmed; none where it is empty, outside a repository, or with no git on PATH", () => {
  using scratch = tempRoot("verbatim-slots-user-");
  const { repository, plain, withoutGit, env, git } = scratchRepositories(scratch.path);
  const user = (tree: string, environment: SlotInputs["env"] = env): string | undefined =>
    slotValues({ ...INPUTS, tree, workspace: tree, userHome: scratch.path, env: environment })[
      "git-user"
    ];

  expect(user(repository)).toBeUndefined();
  writeFileSync(join(scratch.path, ".gitconfig"), "[user]\n\tname =   Home User  \n");
  expect(user(repository)).toBe("Home User");
  expect(user(join(repository, "sub"))).toBe("Home User");
  // A tree below its top shown at a claimed workspace is one the fenced git finds no repository above, so the
  // shared reader refuses it and the slot reads nothing.
  expect(
    slotValues({
      ...INPUTS,
      tree: join(repository, "sub"),
      workspace: "/claimed/sub",
      userHome: scratch.path,
      env,
    })["git-user"],
  ).toBeUndefined();
  expect(user(plain)).toBeUndefined();
  expect(user(repository, { PATH: withoutGit })).toBeUndefined();

  git("-C", repository, "config", "user.name", "Repository User");
  expect(user(repository)).toBe("Repository User");
  git("-C", repository, "config", "user.name", "");
  expect(user(repository)).toBeUndefined();
});

// Claude Code keys its auto-memory directory by this slot (GAPS claude-code `project`): the repository's main
// checkout where the workspace sits in one, its subdirectories and linked worktrees included, the bare repository
// under its worktree, the submodule under one, and the workspace itself under a plain directory. A root is named as
// every path is (claimedPath): the tree's own as the claim, one outside the tree as it is.
// A root ending in a space keeps it, since git prints the path as it is and only the line's terminator goes.
test("the project slot is the main checkout under its subdirectories and linked worktrees, the bare repository under its worktree, the submodule under one, and the workspace under none or no git; the claim names a top level that is the tree", () => {
  using scratch = tempRoot("verbatim-slots-");
  const { repository, linked, plain, withoutGit, env, git } = scratchRepositories(scratch.path);
  const bare = join(scratch.path, "bare.git");
  const ofBare = join(scratch.path, "of-bare");
  const module = join(repository, "module");
  const spaced = join(scratch.path, "spaced ");
  const viaLink = join(scratch.path, "via-link");
  symlinkSync(repository, viaLink);
  git("clone", "-q", "--bare", repository, bare);
  git("-C", bare, "worktree", "add", "-q", ofBare);
  // A submodule's shape without git-submodule's shell script: a `.git` file whose git directory, under the
  // superproject's `.git/modules`, is its own common directory.
  mkdirSync(join(repository, ".git", "modules"));
  initRepository(module, scratch.path, join(repository, ".git", "modules", "module"));
  mkdirSync(join(repository, "sub", "two"));
  mkdirSync(join(module, "sub"));
  initRepository(spaced, scratch.path);
  mkdirSync(join(spaced, "one"));
  const project = (
    tree: string,
    workspace = tree,
    environment: SlotInputs["env"] = env,
  ): string | undefined => slotValues({ ...INPUTS, tree, workspace, env: environment }).project;

  expect(project(repository)).toBe(repository);
  expect(project(join(repository, "sub"))).toBe(repository);
  expect(project(join(repository, "sub", "two"))).toBe(repository);
  expect(project(linked)).toBe(repository);
  expect(project(join(linked, "sub"))).toBe(repository);
  expect(project(ofBare)).toBe(bare);
  expect(project(join(module, "sub"))).toBe(module);
  expect(project(join(spaced, "one"))).toBe(spaced);
  expect(project(plain)).toBe(plain);
  expect(project(join(scratch.path, "missing"))).toBe(join(scratch.path, "missing"));
  expect(project(join(repository, "sub"), join(repository, "sub"), { PATH: withoutGit })).toBe(
    join(repository, "sub"),
  );
  expect(project(repository, "/claimed/work")).toBe("/claimed/work");
  expect(project(join(repository, "sub"), "/claimed/work")).toBe(repository);
  expect(project(plain, "/claimed/work")).toBe("/claimed/work");
  // A tree spelled through a link is its own top level all the same, so the claim names it.
  expect(project(viaLink)).toBe(viaLink);
  expect(project(viaLink, "/claimed/work")).toBe("/claimed/work");
});

test("the git slot answers as the harness's git does: true in a repository, with a ~ in its config, and in a subdirectory; false for an empty .git, no .git, and a caller's GIT_DIR; no value without git on PATH, which a fill refuses", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-slots-"));
  const repository = join(scratch.path, "repository");
  const emptyGit = join(scratch.path, "empty-git");
  const plain = join(scratch.path, "plain");
  const withoutGit = join(scratch.path, "without-git");
  const env = { PATH: process.env.PATH };
  initRepository(repository, scratch.path);
  // A `~` git expands against HOME, and refuses to expand without one (git 2.56: "failed to expand user dir").
  git(repository, scratch.path, ["config", "core.excludesFile", "~/example-ignore"]);
  mkdirSync(join(repository, "sub"));
  mkdirSync(join(emptyGit, ".git"), { recursive: true });
  mkdirSync(plain);
  mkdirSync(withoutGit);
  const gitSlot = (tree: string, environment: SlotInputs["env"] = env): string | undefined =>
    slotValues({ ...INPUTS, tree, env: environment }).git;

  expect(gitSlot(repository)).toBe("true");
  expect(gitSlot(join(repository, "sub"))).toBe("true");
  expect(gitSlot(emptyGit)).toBe("false");
  expect(gitSlot(plain)).toBe("false");
  // The fenced harness answers with the image's own git, so a host without one guesses nothing.
  expect(gitSlot(repository, { PATH: withoutGit })).toBeUndefined();
  expect(() =>
    fillSlots(
      { text: "repo {git}", slots: ["git"] },
      slotValues({ ...INPUTS, tree: repository, env: { PATH: withoutGit } }),
    ),
  ).toThrow("no value for the git slot");
  expect(gitSlot(plain, { ...env, GIT_DIR: join(repository, ".git") })).toBe("false");

  // The caller's own environment, not the inputs', which the rule never passes on: a GIT_DIR there must not reach git.
  onTestFinished(vi.unstubAllEnvs);
  vi.stubEnv("GIT_DIR", join(repository, ".git"));
  expect(gitSlot(plain)).toBe("false");
});

test("filling a slot the request has no value for refuses, naming the rule and its remedy where it has one, the plug-in's own where it has one", () => {
  const prompt = { text: "Shell: {shell}", slots: ["shell"] as const };

  // The default rules are the shared ones, whose shell rule carries a remedy, so a caller without SHELL reads the
  // instruction here as at the build's refusal; claude-code's rules swap in their own shell note and carry none. Each
  // message is compared whole, the words the rule's own.
  expect(() => fillSlots(prompt, {})).toThrow(
    new Error(`no value for the shell slot: ${SLOT_RULES.shell.note}; ${SLOT_RULES.shell.remedy}`),
  );
  expect(() => fillSlots(prompt, {}, undefined, rulesOf(claudeCode))).toThrow(
    new Error(`no value for the shell slot: ${shellRule.note}`),
  );

  const remedied = {
    ...example,
    slots: ["shell"] as const,
    slotRules: {
      shell: { note: "custom shell", remedy: "set EXAMPLE_SHELL", value: () => undefined },
    },
  };
  expect(() => fillSlots(prompt, {}, undefined, rulesOf(remedied))).toThrow(
    new Error("no value for the shell slot: custom shell; set EXAMPLE_SHELL"),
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

// A harness that prints neither git nor the shell, every other slot as the value wherever it stands.
const printsNeither: SlotRenderer = (name, value) =>
  name === "git" || name === "shell" ? [] : [{ before: "", text: value }];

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
  expect(found).toEqual({
    text: marked,
    slots: ["cwd", "home", "model", "date", "os", "git", "temp"],
  });
  expect(fillSlots(found, OPENCODE_VALUES, render)).toBe(live);
});

test("a slot key with no value is no slot: nothing is matched and nothing throws", () => {
  expect(findSlots("value is undefined", { cwd: undefined })).toEqual({
    text: "value is undefined",
    slots: [],
  });
});

// Codex prints `<timezone></timezone>` for a root whose /etc/timezone is empty (GAPS codex `timezone`): the zone is
// the empty string, a value, not an absent one. slotValues keeps it; the finder marks it where the site's `before`
// ends, so a profile built on such a root fills a later zone (left unmarked, it froze the empty element into every
// later derive) and one built under a zone fills it empty there; the census lists nothing for it; at a leaf the
// site names alone an empty leaf is the value whole; a bare empty spelling stands nowhere and marks nothing.
test("an empty slot value stands: kept by slotValues, marked after its site's before or as an empty leaf, listed nowhere, filled as nothing, and filled by a later zone", () => {
  const empty: SlotRule = { kind: "name", note: "an empty zone", value: () => "" };
  const render = rendererOf(codex);
  const element = "<environment_context>\n  <timezone></timezone>\n</environment_context>";
  const marked = findSlots(element, { timezone: "" }, render);

  expect(slotValues(INPUTS, { ...SLOT_RULES, timezone: empty }).timezone).toBe("");
  expect(marked).toEqual({
    text: "<environment_context>\n  <timezone>{timezone}</timezone>\n</environment_context>",
    slots: ["timezone"],
  });
  expect(fillSlots(marked, { timezone: "Europe/Paris" }, render)).toBe(
    element.replace("<timezone>", "<timezone>Europe/Paris"),
  );
  expect(fillSlots(marked, { timezone: "" }, render)).toBe(element);
  expect(censusNotes(planted("", { timezone: "" }), { timezone: "" }, render)).toEqual([]);
  expect(markLive(live({ model: "" }), unpinned({ model: "" }), MODEL_ONLY, ["turn"])).toEqual(
    live({ model: "{model}" }),
  );
  // One empty match per start: two spellings rendered empty after one tag mark once, and fill once.
  const twice: Spelling = (_name, value) => [
    { before: "<t>", text: value, form: "a" },
    { before: "<t>", text: value, form: "b" },
  ];
  expect(findSlots("<t></t>", { timezone: "" }, twice)).toEqual({
    text: "<t>{timezone:a}</t>",
    slots: ["timezone"],
  });
  expect(
    fillSlots({ text: "<t>{timezone:a}</t>", slots: ["timezone"] }, { timezone: "UTC" }, twice),
  ).toBe("<t>UTC</t>");
  // None right where a kept value ends: a workspace path spelling the tag holds the empty zone's `before`.
  const heading = "# AGENTS.md instructions for /tmp/<timezone>";
  const marked2 = findSlots(heading, { cwd: "/tmp/<timezone>", timezone: "" }, render);
  expect(marked2).toEqual({ text: "# AGENTS.md instructions for {cwd}", slots: ["cwd"] });
  expect(fillSlots(marked2, { cwd: "/work", timezone: "Europe/Paris" }, render)).toBe(
    "# AGENTS.md instructions for /work",
  );
  expect(findSlots("abc", { cwd: "" })).toEqual({ text: "abc", slots: [] });
  expect(
    findSlots("day 2026-12-27", { date: "2026-12-27" }, () => [{ before: "", text: "" }]),
  ).toEqual({ text: "day 2026-12-27", slots: [] });
  expect(
    fillSlots({ text: "{date}", slots: ["date"] }, { date: "2026-12-27" }, () => [
      { before: "", text: "" },
    ]),
  ).toBe("");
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
  const profile = {
    ...MEASURED,
    request: { turn: live({ extras }), compact: null, members: {}, process: null },
  };

  const filled = fillProfile(profile, VALUES);
  const filledExtras = filled.request.turn.body.extras as JsonObject;

  expect(Object.keys(filledExtras)).toEqual(["__proto__", "plain"]);
  expect(JSON.stringify(filledExtras)).toBe(
    '{"__proto__":{"note":"/tmp/probe/work"},"plain":"/tmp/probe/work"}',
  );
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

test("profileSlots is every slot marked in the prompt or anywhere in the measured fields, a member's live request included, in rule order", () => {
  expect(profileSlots(MEASURED)).toEqual(["cwd", "home", "model", "date", "os"]);
  // A slot marked in a plug-in member's request alone is the profile's too, so the fill requires its value.
  expect(
    profileSlots({
      ...MEASURED,
      request: {
        ...MEASURED.request,
        members: {
          [memberNameOf("echo", "the test's members")]: live({ note: "under {os-version}" }),
        },
      },
    }),
  ).toEqual(["cwd", "home", "model", "date", "os", "os-version"]);
  expect(
    profileSlots({
      ...MEASURED,
      tools: [],
      wrapping: { ...MEASURED.wrapping, first_turn: EMPTY_FIRST_TURN },
      request: { turn: live({}), compact: null, members: {}, process: null },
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
    turn: live(
      { model: "probe-model-7", messages: [{ content: [{ text: "on 2026-01-02" }] }] },
      {
        "x-example-home": "/tmp/probe/home",
      },
    ),
    compact: live({ system: "/tmp/probe/home" }),
    members: {},
    process: null,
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
    request: {
      turn: {
        query: "",
        headers: { "x-example-home": "/tmp/probe/home" },
        body: { model: "probe-model-7" },
      },
      compact: null,
      members: {},
      process: null,
    },
  };

  const marked = markMeasured(raw, VALUES);

  expect(marked.prompt.text).toBe("cwd {cwd}");
  expect(marked.tools[0]?.description).toBe("under {cwd}");
  expect(marked.wrapping.first_turn.blocks_before[0]?.text).toBe("<env>{os}</env>");
  expect(marked.request.turn).toEqual({
    query: "",
    headers: { "x-example-home": "{home}" },
    body: { model: "{model}" },
  });
});

test("a measured string that already spells a marker is refused by its field path", () => {
  const raw = {
    ...MEASURED,
    prompt: { text: "plain", slots: [] as SlotName[], unstable: [] },
    request: { turn: live({}), compact: null, members: {}, process: null },
    wrapping: { ...MEASURED.wrapping, first_turn: EMPTY_FIRST_TURN },
  };

  expect(() => markMeasured(raw, VALUES)).toThrow(
    "tools[0].description contains the literal marker {cwd}",
  );
});

// A wrapping with nothing in it, for a planted record whose slots stand in the prompt and the body alone.
const NO_WRAPPING = {
  first_turn: EMPTY_FIRST_TURN,
  tool_result: { prefix: "", suffix: "" },
  compaction_prompt: "",
};
// A path a planted text spells as a fixed string: no cwd value is given, so it is text like any other.
const PLANTED_PATH = "/tmp/probe/work";
// A plug-in declaring the model alone, printed in the body's `model` leaf, as the example spells it.
const MODEL_ONLY = rendererOf({ slots: ["model"], slotSite: example.slotSite });
// The model string of each control: it stands in none of the planted texts but at the declared sites.
const CONTROL_MODEL = "probe-model-7";

/** A plug-in's declaration of where it prints a slot, one site at least. */
type Spelling = Harness["slotSite"];

function planted(prompt: string, turn: JsonObject): MeasuredFields {
  return {
    prompt: { text: prompt, slots: [], unstable: [] },
    tools: [],
    wrapping: NO_WRAPPING,
    request: { turn: live(turn), compact: null, members: {}, process: null },
  };
}

test("rendererOf refuses a bare site on a name or word slot by its slot, for the sample at once and for the value asked, since a bare spelling marks a literal the value equals; a path slot's bare site stands, its value minted at build time", () => {
  const bare: Spelling = (_name, value) => [{ before: "", text: value }];
  const sited: Spelling = (name, value) =>
    name === "model"
      ? [{ at: "body.model", before: "", text: value }]
      : [{ before: "Zone: ", text: value }];
  // Labelled for the sample value and bare for the other: the renderer refuses when that value is asked.
  const bareUnderFalse: Spelling = (_name, value) =>
    value === "true"
      ? [{ before: "Is a git repository: ", text: value }]
      : [{ before: "", text: value }];

  expect(() => rendererOf({ slots: ["cwd", "model"], slotSite: bare })).toThrow(
    "the model slot is declared with a bare site: a name is marked after the text before it or at a wire leaf alone",
  );
  expect(() => rendererOf({ slots: ["git"], slotSite: bare })).toThrow(
    "the git slot is declared with a bare site: a word is marked after the text before it or at a wire leaf alone",
  );
  expect(rendererOf({ slots: ["cwd", "home"], slotSite: bare })("cwd", "/w")).toEqual([
    { before: "", text: "/w" },
  ]);
  expect(rendererOf({ slots: ["model", "timezone"], slotSite: sited })("model", "m")).toEqual([
    { at: "body.model", before: "", text: "m" },
  ]);
  expect(rendererOf({ slots: ["timezone"], slotSite: sited })("model", "m")).toEqual([]);
  expect(() => rendererOf({ slots: ["git"], slotSite: bareUnderFalse })("git", "false")).toThrow(
    "the git slot is declared with a bare site",
  );
  // An empty leaf pattern names no leaf: bare, not a site that matches nothing.
  const emptyLeaf: Spelling = (_name, value) => [{ at: "", before: "", text: value }];
  expect(() => rendererOf({ slots: ["model"], slotSite: emptyLeaf })).toThrow(
    "the model slot is declared with a bare site",
  );
});

test("a site at a wire leaf marks the value in that leaf of a live body alone: a model string equal to an item type marks the body's model and the metadata's, and leaves the type; a text field has no wire leaf", () => {
  const render: SlotRenderer = (name, value) =>
    name === "model"
      ? [
          { at: "body.model", before: "", text: value },
          { at: "body.metadata.turn", before: '"model":"', text: value },
        ]
      : [{ before: "", text: value }];
  const values = { model: "message", cwd: PLANTED_PATH };
  const body = {
    model: "message",
    input: [
      {
        type: "message",
        content: [{ type: "input_text", text: `a message from ${PLANTED_PATH}` }],
      },
    ],
    metadata: { turn: '{"model":"message","kind":"message"}' },
  };

  expect(markLive(live(body), unpinned(values), render, ["turn"])).toEqual(
    live({
      model: "{model}",
      input: [{ type: "message", content: [{ type: "input_text", text: "a message from {cwd}" }] }],
      metadata: { turn: '{"model":"{model}","kind":"message"}' },
    }),
  );
  expect(findSlots("the model message", values, render)).toEqual({
    text: "the model message",
    slots: [],
  });
  expect(fillSlots({ text: "{model}", slots: ["model"] }, values, render)).toBe("message");
});

test("undeclaredSites lists a name value spelled where no site is declared, once per slot and leaf with the text around it, the stored row without it; a word in prose, a path, and the prompt's slot list are not listed", () => {
  const render: Spelling = (name, value) => {
    if (name === "model") return [{ at: "body.model", before: "", text: value }];
    if (name === "git") return [{ before: "Is a git repository: ", text: value }];

    return [{ before: "", text: value }];
  };
  const values = { model: "example", cwd: PLANTED_PATH, git: "false", date: "2026-01-02" };
  const raw: MeasuredFields = {
    prompt: {
      text: `You are the example harness in ${PLANTED_PATH}. Set replace_all to false. Is a git repository: false`,
      slots: [],
      unstable: [],
    },
    tools: [
      {
        type: "function",
        name: "read",
        description: "Read a file; an example path. Dated 2026-01-02, example.",
      },
    ],
    wrapping: NO_WRAPPING,
    request: {
      turn: live({
        model: "example",
        messages: [
          { content: "the example harness again" },
          { content: "the example harness once more" },
        ],
      }),
      compact: null,
      members: {},
      process: null,
    },
  };

  const declared = rendererOf({ slots: ["cwd", "model", "git"], slotSite: render });

  const marked = markMeasured(raw, values, declared);
  // The build lists the slots it marked, a name the census must not read as a spelling.
  const listed = {
    ...marked,
    prompt: { ...marked.prompt, slots: ["cwd", "model", "git"] as SlotName[] },
  };

  expect(marked.prompt.text).toBe(
    "You are the example harness in {cwd}. Set replace_all to false. Is a git repository: {git}",
  );
  expect(marked.request.turn).toEqual({
    ...raw.request.turn,
    body: { ...raw.request.turn.body, model: "{model}" },
  });
  expect(undeclaredSites(listed, markingOf({ model: "model" }), declared)).toEqual([]);
  expect(undeclaredSites(listed, markingOf(values), declared)).toEqual([
    {
      name: "model",
      spelling: "example",
      leaf: "prompt.text",
      excerpt: "You are the example harness in {cwd}. S...",
      wire: undefined,
    },
    {
      name: "model",
      spelling: "example",
      leaf: "request.turn.body.messages[*].content",
      excerpt: "the example harness again",
      wire: { request: ["turn"], leaf: "body.messages[*].content" },
    },
    {
      name: "model",
      spelling: "example",
      leaf: "tools[*].description",
      excerpt: "Read a file; an example path. Dated 2026-01...",
      wire: undefined,
    },
    {
      name: "date",
      spelling: "2026-01-02",
      leaf: "tools[*].description",
      excerpt: "...example path. Dated 2026-01-02, example.",
      wire: undefined,
    },
  ]);
  expect(censusNotes(listed, values, declared)).toEqual([
    'model "example" at prompt.text',
    'model "example" at request.turn.body.messages[*].content',
    'model "example" at tools[*].description',
    'date "2026-01-02" at tools[*].description',
  ]);
});

// The neutral tool and text-part records carry the parser's `type`, whatever the wire spelled there; a body's
// `type` leaves are the wire's own. The session a body continued is the build's placement, masked where it measured.
test("the census reads the harness's own text: a model string equal to a neutral record's discriminator is no row, a body's wire type is, and a spelling inside the body's own session id is none", () => {
  const declared = MODEL_ONLY;
  const session = "0193b4c2-abcd-7000-8000-000000000001";
  const raw: MeasuredFields = {
    prompt: { text: "a plain prompt", slots: [], unstable: [] },
    tools: [{ type: "function", name: "read", description: "a function that reads" }],
    wrapping: {
      ...NO_WRAPPING,
      first_turn: { ...EMPTY_FIRST_TURN, blocks_before: [{ type: "text", text: "no words here" }] },
    },
    request: {
      turn: live({
        model: "function",
        input: [{ type: "message", content: "hello" }],
        client_metadata: { thread_id: session },
      }),
      compact: null,
      members: {},
      process: null,
    },
  };
  const rows = (model: string, sessionId: string): string[] =>
    undeclaredSites(markMeasured(raw, { model }, declared), markingOf({ model }), declared, {
      prompt: [],
      leaves: [],
      sessions: { turn: sessionId, compact: null, members: {}, process: null },
    }).map((site) => undeclaredSiteGap(site).note);

  expect(rows("function", "")).toEqual(['model "function" at tools[*].description']);
  expect(rows("text", "")).toEqual([]);
  expect(rows("message", "")).toEqual(['model "message" at request.turn.body.input[*].type']);
  expect(rows("abcd", session)).toEqual([]);
  expect(rows("abcd", "")).toEqual(['model "abcd" at request.turn.body.client_metadata.thread_id']);
});

// The process request's row names the process request, as the compaction's names the compaction: the census reads
// the request by its keys, so the row's typed leaf and the check's reading agree.
test("the census names a process request's row as the process request's", () => {
  const declared = MODEL_ONLY;
  const fixed = markMeasured(
    {
      prompt: { text: "a plain prompt", slots: [], unstable: [] },
      tools: [],
      wrapping: NO_WRAPPING,
      request: {
        turn: live({ model: "probe" }),
        compact: null,
        process: live({ model: "probe", note: "probe again" }),
        members: {},
      },
    },
    { model: "probe" },
    declared,
  );
  const rows = undeclaredSites(
    fixed,
    { ...markingOf({ model: "probe" }), process: unpinned({ model: "probe" }) },
    declared,
  );

  expect(rows.map((site) => [site.leaf, site.wire])).toEqual([
    ["request.process.body.note", { request: ["process"], leaf: "body.note" }],
  ]);
  const [row] = rows;
  expect(row === undefined ? undefined : undeclaredSiteGap(row).wire).toEqual({
    request: ["process"],
    leaf: "body.note",
  });
});

// A member without a name has no row to carry: the census refuses it by name before a row is written.
test("the census refuses a member without a name", () => {
  const nameless: MeasuredFields = {
    prompt: { text: "a plain prompt", slots: [], unstable: [] },
    tools: [],
    wrapping: NO_WRAPPING,
    request: {
      turn: live({ model: "probe" }),
      compact: null,
      process: null,
      members: { "": live({ model: "probe", note: "probe again" }) },
    },
  };

  expect(() =>
    undeclaredSites(nameless, { ...markingOf({ model: "probe" }), members: {} }, MODEL_ONLY),
  ).toThrow("the profile's request.members names a member without a name");
});

// A plug-in member's live request is read under the member's own values and session (`Harness.suite`): a spelling
// of the member's model value outside the declared sites is a row at the member's leaf, and one inside the
// member's own session id is none.
test("the census reads a member's live request under the member's own values and session: a spelling outside the declared sites is a row at the member's leaf, one inside the member's session id is none", () => {
  const declared = MODEL_ONLY;
  const session = "0193b4c2-abcd-7000-8000-000000000002";
  const member = (model: string): LiveRequest =>
    markLive(
      live({ model, note: `${model} again`, thread: session }),
      unpinned({ model }),
      declared,
      ["members", memberNameOf("echo", "the test's members")],
    );
  // The fixed fields are marked first, as a build marks them, and the member's marked request joins after.
  const fixed = markMeasured(
    {
      prompt: { text: "a plain prompt", slots: [], unstable: [] },
      tools: [],
      wrapping: NO_WRAPPING,
      request: { turn: live({ model: "probe" }), compact: null, process: null, members: {} },
    },
    { model: "probe" },
    declared,
  );
  const marked = (model: string): MeasuredFields => ({
    ...fixed,
    request: {
      ...fixed.request,
      members: { [memberNameOf("echo", "the test's members")]: member(model) },
    },
  });
  const rows = (model: string, sessionId: string): string[] =>
    undeclaredSites(
      marked(model),
      {
        ...markingOf({ model: "probe" }),
        members: { [memberNameOf("echo", "the test's members")]: unpinned({ model }) },
      },
      declared,
      {
        prompt: [],
        leaves: [],
        sessions: {
          turn: "",
          compact: null,
          process: null,
          members: { [memberNameOf("echo", "the test's members")]: sessionId },
        },
      },
    ).map((site) => undeclaredSiteGap(site).note);

  expect(rows("member", "")).toEqual(['model "member" at request.members.echo.body.note']);
  expect(rows("abcd", session)).toEqual(['model "abcd" at request.members.echo.body.note']);
  expect(rows("abcd", "")).toEqual([
    'model "abcd" at request.members.echo.body.note',
    'model "abcd" at request.members.echo.body.thread',
  ]);
});

// Two builds of one harness differ in the tokens its grammar owns: a codex turn id in the metadata string, an
// antigravity restart stamp in a notice, beside or inside a spelling of the model string. The stored rows must read
// alike, or profile check reports the build's own variation as drift: a leaf the two runs disagreed in is not read,
// and a leaf they agreed in is, whatever order its keys were walked in.
test.each([
  {
    case: "a codex turn id beside the model string in the turn metadata",
    model: "turn_id",
    leaf: (token: string) => ({
      client_metadata: { "x-codex-turn-metadata": `{"turn_id":"${token}","model":"turn_id"}` },
    }),
    tokens: ["0193b4c2-1111-7000-8000-000000000001", "0193b4c2-2222-7000-8000-000000000002"],
    varied: ["body.client_metadata.x-codex-turn-metadata"],
    unread: ['model "turn_id" at request.turn.body.client_metadata.x-codex-turn-metadata'],
    rows: [],
  },
  {
    case: "an antigravity restart stamp spelling the model string in its minutes",
    model: "30",
    leaf: (token: string) => ({
      messages: [{ role: "system", content: `[Message] timestamp=${token} sender=system` }],
    }),
    tokens: ["2026-12-27T10:30:00Z", "2026-12-27T10:31:00Z"],
    varied: ["body.messages[*].content"],
    unread: ['model "30" at request.turn.body.messages[*].content'],
    rows: [],
  },
  {
    case: "an antigravity restart stamp beside the model string, the message's keys walked in either order",
    model: "system",
    leaf: (token: string) =>
      token.startsWith("a")
        ? { messages: [{ role: "system", content: "[Message] sender=system" }] }
        : { messages: [{ content: "[Message] sender=system", role: "system" }] },
    tokens: ["a", "b"],
    varied: [],
    unread: [],
    rows: [
      'model "system" at request.turn.body.messages[*].content',
      'model "system" at request.turn.body.messages[*].role',
    ],
  },
])(
  "the stored undeclared-site rows of two builds agree across $case",
  ({ model, leaf, tokens, varied, unread, rows }) => {
    const declared = MODEL_ONLY;
    const build = (token: string, leaves: readonly string[]): string[] => {
      const marked = markMeasured(planted("", { model, ...leaf(token) }), { model }, declared);
      const sites = undeclaredSites(marked, markingOf({ model }), declared, {
        prompt: [],
        leaves,
        sessions: { turn: "", compact: null, members: {}, process: null },
      });

      return sites.map((site) => undeclaredSiteGap(site).note);
    };
    const [first, second] = tokens.map((token) => build(token, varied));
    // The control: with no leaf set aside, the first build reads the spelling the runs vary in.
    const unguarded = build(tokens[0] as string, []);

    expect(first).toEqual([...rows]);
    expect(second).toEqual([...rows]);
    expect(unguarded).toEqual([...unread, ...rows].sort());
  },
);

// The compaction body comes from the suite that compacts, marked under its own placement's values, whose day is
// read from the clock again: a build across midnight marks the two bodies under two days, and the census reads each
// against the values that marked it, or the compaction's bare day is missed. A body whose store pinned a day over
// the reading printed both days, so the census reads both, or the pinned day's bare spelling is missed.
test("the census reads each live body against the values that marked it: a compaction body lists its own day's bare spelling, which the turn's values would miss; a body under a pinned day lists that day's beside the read day's", () => {
  const dated: Spelling = (name, value) =>
    name === "date" ? [{ before: "day ", text: value }] : [{ before: "", text: value }];
  const declared = rendererOf({ slots: ["date"], slotSite: dated });
  const turn = unpinned({ date: "2026-01-02" });
  const compact = unpinned({ date: "2026-01-03" });
  const crossing: TurnValues = { read: { date: "2026-01-05" }, pinned: { date: "2026-01-04" } };
  const marked: MeasuredFields = {
    ...planted("", {}),
    request: {
      turn: markLive(live({ system: "day 2026-01-02 and 2026-01-02 again" }), turn, declared, [
        "turn",
      ]),
      compact: markLive(
        live({ system: "day 2026-01-03 and 2026-01-03 again" }),
        compact,
        declared,
        ["compact"],
      ),
      members: {},
      process: markLive(
        live({ system: "day 2026-01-04, now 2026-01-05, and 2026-01-04 again" }),
        crossing,
        declared,
        ["process"],
      ),
    },
  };
  const rows = (values: MarkingValues): string[] =>
    undeclaredSites(marked, values, declared).map((site) => undeclaredSiteGap(site).note);
  const bodies = { prompt: turn.read, turn, compact, members: {} };

  expect(marked.request.compact).toEqual(live({ system: "day {date} and 2026-01-03 again" }));
  expect(marked.request.process).toEqual(
    live({ system: "day {date}, now 2026-01-05, and 2026-01-04 again" }),
  );
  expect(rows({ ...bodies, process: crossing })).toEqual([
    'date "2026-01-02" at request.turn.body.system',
    'date "2026-01-03" at request.compact.body.system',
    'date "2026-01-04" at request.process.body.system',
    'date "2026-01-05" at request.process.body.system',
  ]);
  expect(rows({ ...bodies, process: unpinned(crossing.read) })).toEqual([
    'date "2026-01-02" at request.turn.body.system',
    'date "2026-01-03" at request.compact.body.system',
    'date "2026-01-05" at request.process.body.system',
  ]);
  expect(rows(markingOf(turn.read))).toEqual(['date "2026-01-02" at request.turn.body.system']);
});

// A value's own edge that is no word character is a boundary itself: `# Environment` after `foo` and `claude[1m]`
// before `x` are the value, while `linux` inside `linuxbrew` stays a word.
test("a value whose edge is no word character is bounded by its own edge, and a word edge still needs a non-word neighbour", () => {
  expect(findSlots("foo# Environment bar", { model: "# Environment" })).toEqual({
    text: "foo{model} bar",
    slots: ["model"],
  });
  expect(findSlots("use claude[1m]x now", { model: "claude[1m]" })).toEqual({
    text: "use {model}x now",
    slots: ["model"],
  });
  expect(findSlots("xclaude[1m] now", { model: "claude[1m]" })).toEqual({
    text: "xclaude[1m] now",
    slots: [],
  });
  expect(findSlots("linuxbrew keeps linux", { os: "linux" })).toEqual({
    text: "linuxbrew keeps {os}",
    slots: ["os"],
  });
});

test("a spelling inside one of the prompt's unstable spans is no site: the build measured that text as the harness's own; the same spelling outside the spans is listed", () => {
  const declared = MODEL_ONLY;
  const text = "stamp 10:30:00 then 30 again";
  const marked = markMeasured(planted(text, { model: "30" }), { model: "30" }, declared);
  const stamp = { start: text.indexOf("10:30:00"), end: text.indexOf("10:30:00") + 8 };

  expect(censusNotes(marked, { model: "30" }, declared)).toEqual(['model "30" at prompt.text']);
  const varying = {
    prompt: [stamp],
    leaves: [],
    sessions: { turn: "", compact: null, members: {}, process: null },
  };

  expect(undeclaredSites(marked, markingOf({ model: "30" }), declared, varying)).toEqual([
    {
      name: "model",
      spelling: "30",
      leaf: "prompt.text",
      excerpt: "stamp 10:30:00 then 30 again",
      wire: undefined,
    },
  ]);
  expect(
    undeclaredSites(
      markMeasured(planted("stamp 10:30:00 only", { model: "30" }), { model: "30" }, declared),
      markingOf({ model: "30" }),
      declared,
      varying,
    ),
  ).toEqual([]);
});

// The harness prints a model it has no catalog name for as `You are powered by the model <id>.` (GAPS claude-code
// `model-row`; the fixture profile carries the sentence), and a named one as `You are powered by the model named
// <name>. The exact model ID is <id>.`: both sentences are sites, the first bounded by its period, so the word
// `named` of the second is never read as an id.
test("claude-code declares the unknown-model sentence beside the named one: the probe name's sentence is marked and lists nothing; the named form marks the id alone, a model string equal to `named` included", () => {
  const render = rendererOf(claudeCode);
  const unknown = (m: string): MeasuredFields =>
    planted("", {
      model: m,
      messages: [
        {
          role: "system",
          content: `# Environment\n\nYou are powered by the model ${m}.\n\nToday's date is 2026-01-02.`,
        },
      ],
    });
  const named = (id: string, display: string): MeasuredFields =>
    planted("", {
      model: id,
      messages: [
        {
          role: "system",
          content: `You are powered by the model named ${display}. The exact model ID is ${id}.`,
        },
      ],
    });

  const marked = markMeasured(unknown("probe-model"), { model: "probe-model" }, render);
  expect(marked.request.turn.body.messages).toEqual([
    {
      role: "system",
      content:
        "# Environment\n\nYou are powered by the model {model:sentence}\n\nToday's date is 2026-01-02.",
    },
  ]);
  expect(censusNotes(marked, { model: "probe-model" }, render)).toEqual([]);
  expect(fillProfile(marked, { model: "other-model" }, render).request.turn.body.messages).toEqual(
    unknown("other-model").request.turn.body.messages,
  );

  const display = markMeasured(
    named("claude-fable-5-1", "Fable 5.1"),
    { model: "claude-fable-5-1" },
    render,
  );
  expect(display.request.turn.body.messages).toEqual([
    {
      role: "system",
      content: "You are powered by the model named Fable 5.1. The exact model ID is {model}.",
    },
  ]);
  expect(censusNotes(display, { model: "claude-fable-5-1" }, render)).toEqual([]);

  const collision = markMeasured(named("named", "named"), { model: "named" }, render);
  expect(collision.request.turn.body.messages).toEqual([
    {
      role: "system",
      content: "You are powered by the model named {model}. The exact model ID is {model}.",
    },
  ]);
});

// Each shipped plug-in with a model string equal to one of its own boundary literals: the text and body a planted
// record spells with the literal fixed and `m` at the sites the plug-in declares (`json` at a site spelled as JSON).
// The marked record keeps the literal, marks the declared sites, and lists the literal's spellings; the control
// string marks the same sites and lists nothing. A bare model site would mark every literal here away, and a
// derive cutting on it would lose its boundary.
const LITERALS: readonly {
  readonly plugin: Harness;
  readonly literal: string;
  readonly fields: (m: string, json: string) => MeasuredFields;
  readonly undeclared: readonly string[];
}[] = [
  {
    plugin: opencode,
    literal: "available_skills",
    fields: (m) => {
      const system =
        "You are OpenCode.\n\n<available_skills>\n  <skill>\n    <name>probe-skill</name>\n  </skill>\n</available_skills>\n\n" +
        `# Your Model\n- Name: ${m}\n- Provider ID: anthropic\n- Model ID: ${m}\n\n<env>\n  Today's date: Sun Dec 27 2026\n</env>`;

      return planted(system, { model: m, system: [{ type: "text", text: system }], messages: [] });
    },
    undeclared: [
      'model "available_skills" at prompt.text',
      'model "available_skills" at request.turn.body.system[*].text',
    ],
  },
  {
    plugin: codex,
    literal: "message",
    fields: (m, json) =>
      planted("", {
        model: m,
        instructions: "You are Codex.",
        input: [
          {
            type: "message",
            role: "user",
            content: [
              {
                type: "input_text",
                text: `<environment_context>\n  <cwd>${PLANTED_PATH}</cwd>\n  <shell>bash</shell>\n</environment_context>`,
              },
            ],
          },
        ],
        client_metadata: { "x-codex-turn-metadata": `{"model":"${json}","turn_id":"t1"}` },
      }),
    undeclared: ['model "message" at request.turn.body.input[*].type'],
  },
  {
    plugin: claudeCode,
    literal: "# Environment",
    fields: (m) =>
      planted("You are Claude Code.", {
        model: m,
        system: [{ type: "text", text: "You are Claude Code." }],
        messages: [
          { role: "user", content: "hello" },
          {
            role: "system",
            content: `# Environment\n - Primary working directory: ${PLANTED_PATH}\n\nYou are powered by the model named ${m}. The exact model ID is ${m}.\n\nToday's date is 2026-01-02.`,
          },
        ],
      }),
    undeclared: ['model "# Environment" at request.turn.body.messages[*].content'],
  },
  {
    plugin: antigravity,
    literal: "skills",
    fields: (m) => {
      const system = `You are agy.\n\nAvailable skills:\n- probe-skill (${PLANTED_PATH}/.agents/skills/probe-skill)\n</skills>\n\n<user_rules>\nbe brief\n</user_rules>\n`;

      return planted(system, {
        model: m,
        messages: [{ role: "system", content: [{ type: "text", text: system }] }],
      });
    },
    undeclared: [
      'model "skills" at prompt.text',
      'model "skills" at request.turn.body.messages[*].content[*].text',
    ],
  },
];

test.each(LITERALS)(
  "$plugin.name declares the model's sites so a model string equal to its literal $literal leaves the literal, marks the sites, and lists the spelling; the control marks the sites and lists nothing",
  ({ plugin, literal, fields, undeclared }) => {
    const render = rendererOf(plugin);
    const expected = fields("{model}", "{model:json}");
    const underLiteral = markMeasured(fields(literal, literal), { model: literal }, render);
    const underControl = markMeasured(
      fields(CONTROL_MODEL, CONTROL_MODEL),
      { model: CONTROL_MODEL },
      render,
    );

    expect(underLiteral).toEqual(expected);
    expect(underControl).toEqual(expected);
    expect(censusNotes(underLiteral, { model: literal }, render)).toEqual([...undeclared]);
    expect(undeclaredSites(underControl, markingOf({ model: CONTROL_MODEL }), render)).toEqual([]);
  },
);

test("a plug-in's own slot rule replaces the shared value and note under the shared kind, is covered by the identity, and is refused for a slot outside its declaration", () => {
  const own = {
    ...example,
    slotRules: { model: { note: "the model the plug-in reads", value: () => "own-model" } },
  };

  expect(slotValues(INPUTS, rulesOf(own)).model).toBe("own-model");
  expect(slotValues(INPUTS, rulesOf({ ...example, slotRules: undefined })).model).toBe(
    "probe-model-7",
  );
  expect(slotIdentity(own).rules.find((rule) => rule.name === "model")).toEqual({
    name: "model",
    kind: "name",
    note: "the model the plug-in reads",
  });
  // The identity sees a reader through its note alone (the contract's rule), so a profile built under the shared
  // reading is told apart from one under the plug-in's by the note, and a reader that keeps its note is not.
  expect(slotIdentity(own)).not.toEqual(slotIdentity(example));
  expect(
    slotIdentity({
      ...example,
      slotRules: { model: { note: "the model the plug-in reads", value: () => "other" } },
    }),
  ).toEqual(slotIdentity(own));
  expect(() =>
    rulesOf({ ...example, slotRules: { timezone: { note: "a zone", value: () => "UTC" } } }),
  ).toThrow("the timezone slot has a rule of the plug-in's own and is not among its slots");
});

// A harness's own prose may spell a name slot's value as a word (a system prompt listing the current line's model
// ids, a clock tool's description naming UTC): a site there would fill the word with the slot's value, so the
// plug-in names the prose by pattern and the census passes over its matches alone, for that slot alone. The
// controls: no prose declared, another slot's prose, and a sentence moved past its pattern each list the row again.
test("the census passes over a name slot's spelling inside that slot's declared prose, and lists it under no prose, another slot's prose, or a moved sentence; the identity covers the prose; a non-global pattern or a word slot's prose is refused", () => {
  const listing = /Model IDs[^.\n]*\./g;
  const prose: SlotProse = { model: [listing] };
  const sentence = "Model IDs - Fable: 'fable-2', Sonnet: 'sonnet-6', Haiku: 'haiku-5'.";
  const fields = (text: string, model: string): MeasuredFields =>
    markMeasured(
      planted(`# Environment\n - ${text} Default to the latest.`, {
        model,
        system: [{ type: "text", text }],
      }),
      { model },
      MODEL_ONLY,
    );
  const rows = (marked: MeasuredFields, model: string, declared: SlotProse): string[] =>
    censusNotes(marked, { model }, MODEL_ONLY, declared);
  const listed = (model: string): string[] => [
    `model "${model}" at prompt.text`,
    `model "${model}" at request.turn.body.system[*].text`,
  ];
  const under = fields(sentence, "sonnet-6");
  // A prefix of a listed id stands as a whole word of it, `-` being no word character.
  const prefix = fields(sentence, "sonnet");
  const moved = fields(sentence.replace("Model IDs", "Model ids"), "sonnet-6");

  expect(rows(under, "sonnet-6", prose)).toEqual([]);
  expect(rows(prefix, "sonnet", prose)).toEqual([]);
  expect(rows(under, "sonnet-6", {})).toEqual(listed("sonnet-6"));
  expect(rows(prefix, "sonnet", {})).toEqual(listed("sonnet"));
  expect(rows(under, "sonnet-6", { date: [listing] })).toEqual(listed("sonnet-6"));
  expect(rows(moved, "sonnet-6", prose)).toEqual(listed("sonnet-6"));

  const declared = { ...example, slotProse: prose };
  expect(slotIdentity(declared)).not.toEqual(slotIdentity(example));
  expect(slotIdentity({ ...example, slotProse: { model: [] } })).toEqual(slotIdentity(example));
  expect(() => rendererOf({ ...example, slotProse: { model: [/Model IDs/] } })).toThrow(
    "the model slot's prose pattern /Model IDs/ lacks the global flag",
  );
  expect(() => slotIdentity({ ...example, slotProse: { git: [/false/g] } })).toThrow(
    "the git slot has prose declared and is a word slot, whose spelling in prose the census never lists",
  );
});

// The control that the shared shell rule still serves the other harnesses: opencode's row measured `sh` under
// SHELL=/bin/sh, where Claude Code's own reading names the shell it picks with the login shell after it. The
// default zsh is looked for where the test plants one, through the rule's seam, so the reading is the fixture's
// under a zsh and under none, never the host's.
test("the shell slot reads SHELL's basename for a plug-in with the shared rule, and the harness's own choice for one with its rule", () => {
  // Claude Code's reading opens the placement's settings files, so the placement is a scratch tree, not a fixed path.
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-slots-"));
  const placed = { ...INPUTS, home: join(scratch.path, "home"), tree: join(scratch.path, "work") };
  const underSh = { ...placed, env: { SHELL: "/bin/sh" } };
  const unset = { ...placed, env: {} };
  const zsh = join(scratch.path, "bin", "zsh");
  const rules = rulesOf({
    ...claudeCode,
    slotRules: { shell: { ...shellRule, value: (inputs) => shellLine(inputs, zsh) } },
  });

  expect(slotValues(underSh, rulesOf(opencode)).shell).toBe("sh");
  expect(slotValues(unset, rulesOf(opencode)).shell).toBeUndefined();
  expect(slotValues(underSh, rules).shell).toBe("bash (login shell: sh)");
  expect(slotValues(unset, rules).shell).toBe("bash");
  outputFileSync(zsh, "", { mode: 0o755 });
  expect(slotValues(underSh, rules).shell).toBe("zsh (login shell: sh)");
  expect(slotValues(unset, rules).shell).toBe("zsh");
});

// The git slot answers true under a home whose global configuration is invalid: repository discovery reads the
// repository's files in-process (src/git), so the home's file cannot fail it.
test("the git slot answers true under an user home, or a harness home, whose global configuration is invalid, as the harness's line does", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-slots-"));
  const userHome = join(scratch.path, "home");
  const home = join(userHome, ".harness");
  const repository = join(scratch.path, "repository");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(userHome, ".gitconfig"), "[core\n");
  writeFileSync(join(home, ".gitconfig"), "[core\n");
  // The repository is made under the scratch, whose home holds no broken configuration; the slot reads under the homes.
  initRepository(repository, scratch.path);

  expect(
    slotValues({ ...INPUTS, tree: repository, home, userHome, env: { PATH: process.env.PATH } })
      .git,
  ).toBe("true");
});

// A derive cuts the prompt it clones at the words its harness prints around what it regenerates; a recorded cwd
// may spell those words, so the cut is made in the marked text and the pieces filled around the splice, whose own
// text, a file the placement holds, never passes through the fill. The spellings are the renderer's (the git
// state as `no`).
test("a marked text is filled around its splices: the profile's words filled, a splice's text as given, the splices held in order", () => {
  const values = { cwd: "/work/<skills>", git: "false" };
  const render = sitesWith("repo: ");
  const marked = "cwd {cwd}\n<skills>\n- old ({cwd}/a)\n</skills>\nrepo: {git}\n";
  const listing = marked.indexOf("<skills>\n") + "<skills>\n".length;
  const close = marked.indexOf("</skills>");
  const splice = { from: listing, to: close, text: "- new ({cwd}/b)\n" };

  expect(fillText("cwd {cwd} repo: {git}", values, render)).toBe("cwd /work/<skills> repo: no");
  expect(fillSpliced(marked, [splice], values, render)).toBe(
    "cwd /work/<skills>\n<skills>\n- new ({cwd}/b)\n</skills>\nrepo: no\n",
  );
  expect(fillSpliced(marked, [], values, render)).toBe(fillText(marked, values, render));
  expect(() =>
    fillSpliced(marked, [{ from: close, to: close, text: "" }, splice], values, render),
  ).toThrow("out of order or overlaps");
});

// A build marks the probe's prompt with the values the rules found; a slot the harness prints whose rule found
// none (no git, no SHELL on the build host) would leave the harness's own spelling unmarked and frozen into the
// profile, so the build asks which first. The specimen: a build without git kept opencode's `no` literal.
test("the printed slots without a value are named for a build to refuse: git under a harness that prints it, none under one that prints neither or declares no sites", () => {
  const unvalued = omit(VALUES, ["git", "shell"]);
  const printsGit = sitesWith("repo: ");

  expect(unvaluedPrintedSlots(unvalued, printsGit)).toEqual(["git"]);
  expect(unvaluedPrintedSlots(unvalued, printsNeither)).toEqual([]);
  expect(unvaluedPrintedSlots(VALUES, printsGit)).toEqual([]);
  // A harness with no sites matches its values wherever they stand and declares nothing to refuse on.
  expect(unvaluedPrintedSlots(unvalued)).toEqual([]);
});

// The probe placement with a repository is the positive control for the git slot: a fence whose image lacks git
// prints `no` there while this host's git says true, which marks nothing and keeps `no` frozen in the profile, so
// the build asks whether every printed slot with a value got its marker. The specimen: the container image
// before it carried git.
test("a printed slot with a value that the marked profile carries no marker for is named for a build to refuse", () => {
  const printsGit = sitesWith("repo: ");
  const values = { ...VALUES, git: "true" };
  const marked = {
    ...MEASURED,
    prompt: { text: "repo: no", slots: [] as SlotName[], unstable: [] },
  };
  const markedWell = {
    ...MEASURED,
    prompt: { text: "repo: {git}", slots: ["git"] as SlotName[], unstable: [] },
  };

  expect(unmarkedPrintedSlots(marked, values, printsGit)).toEqual(["git"]);
  expect(unmarkedPrintedSlots(markedWell, values, printsGit)).toEqual([]);
  // A harness that prints neither state, and a host whose rule found no value, ask for no marker.
  expect(unmarkedPrintedSlots(marked, values, printsNeither)).toEqual([]);
  expect(unmarkedPrintedSlots(marked, { ...VALUES, git: undefined }, printsGit)).toEqual([]);
});
