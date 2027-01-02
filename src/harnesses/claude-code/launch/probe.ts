// The probe Claude Code is driven through: one suite per shape the request can take, each a session that touches
// what the plug-in must reproduce, in this harness's own tool names, ending in its compaction. Tool paths carry
// `{workspace}`, which the runner fills, because Read and Edit take absolute paths.

import type {
  ProbeFile,
  ProbeRepository,
  ProbeStep,
  ProbeSuite,
  ToolCall,
} from "../../../profile/probe/runner/records.ts";
import type { Metrics } from "../../../request/records.ts";
import type { Placement } from "../../contract/records/records.ts";
import { memoryPathAt } from "../request/blocks.ts";

const NOTES = "{workspace}/notes.txt";
const SCRIPT = "{workspace}/hello.sh";
const MISSING = "{workspace}/missing.txt";
// What git needs to see a repository at the workspace (setup.c, is_git_directory): a HEAD naming a ref, and the
// objects and refs directories, each held by one file since the laying makes no empty directory. Every suite's
// workspace is one, so the git status reminder is measured at an opening, after the harness's own compaction, and
// on a compaction turn, and the environment's git line reads true live and derived alike; the writer's members lay
// no files, so the gate reads the other state there.
const GIT_PLACEHOLDER: readonly ProbeFile[] = [
  { root: "workspace", path: ".git/HEAD", text: "ref: refs/heads/main\n" },
  { root: "workspace", path: ".git/objects/.keep", text: "" },
  { root: "workspace", path: ".git/refs/.keep", text: "" },
];
// The files every suite's steps read: the project file, the notes, and the script the first turn edits.
const PROJECT_FILES: readonly ProbeFile[] = [
  { root: "workspace", path: "CLAUDE.md", text: "# Probe project\n\nAnswer tersely.\n" },
  { root: "workspace", path: "notes.txt", text: "probe notes\n" },
  { root: "workspace", path: "hello.sh", text: "echo hello\n" },
];
const WORKSPACE_FILES: readonly ProbeFile[] = [...PROJECT_FILES, ...GIT_PLACEHOLDER];
const GREET_SKILL: ProbeFile = {
  root: "workspace",
  path: ".claude/skills/greet/SKILL.md",
  text: "---\nname: greet\ndescription: Greets the probe\n---\n\nSay hello to the probe.\n",
};
// A second skill under another name and description, so the listing is seen computed, not cloned.
const TALLY_SKILL: ProbeFile = {
  root: "workspace",
  path: ".claude/skills/tally/SKILL.md",
  text: "---\nname: tally\ndescription: Counts the probe's notes\n---\n\nCount the lines of notes.txt.\n",
};
const PLACEMENT_FILES: readonly ProbeFile[] = [...WORKSPACE_FILES, GREET_SKILL];
const MEMORY_TEXT = "# Memory\n\n- The probe likes short answers.\n";
// A workspace with a history, so the git status reminder is measured over every line it has: a branch other than
// the remote's default, two commits, a tracked file changed in the tree, one staged, untracked files, an untracked
// directory (the skills folder), and a user the user-level configuration names. hello.sh stays untracked, since
// the first turn edits it and the opening's status is read once; the reader's state is what the opening saw.
const REPOSITORY_BRANCH = "probe-work";
const REPOSITORY_REMOTE_HEAD = "develop";
const NOTES_COMMITTED = "probe notes\nfirst draft\n";
const GUIDE_TEXT = "# Guide\n\nRead the notes first.\n";
const STAGED_TEXT = "staged before the session\n";
const REPOSITORY_FILES: readonly ProbeFile[] = [
  ...PROJECT_FILES,
  { root: "workspace", path: "docs/guide.md", text: GUIDE_TEXT },
  { root: "workspace", path: "staged.txt", text: STAGED_TEXT },
  { root: "workspace", path: ".git/HEAD", text: `ref: refs/heads/${REPOSITORY_BRANCH}\n` },
  {
    root: "workspace",
    path: ".git/config",
    text: "[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n\tlogallrefupdates = true\n",
  },
  { root: "workspace", path: ".git/objects/.keep", text: "" },
  { root: "workspace", path: ".git/refs/.keep", text: "" },
  GREET_SKILL,
  // The user the reminder names, from the file git reads under the user home: the `git-user` slot's value.
  {
    root: "userHome",
    path: ".gitconfig",
    text: "[user]\n\tname = Probe Git User\n\temail = probe-git-user@probe.invalid\n",
  },
];
const REPOSITORY: ProbeRepository = {
  branch: REPOSITORY_BRANCH,
  commits: [
    { subject: "add the notes", files: { "notes.txt": NOTES_COMMITTED } },
    { subject: "add the guide", files: { "docs/guide.md": GUIDE_TEXT } },
  ],
  staged: ["staged.txt"],
  remoteHead: REPOSITORY_REMOTE_HEAD,
};

const FIRST_TURN: readonly ProbeStep[] = [
  { type: "user", text: "Read notes.txt, run hello.sh, then fix the greeting in it." },
  { type: "model", text: "Starting with the notes.", tool_calls: [read(NOTES, "probe notes")] },
  {
    type: "model",
    text: "",
    tool_calls: [
      {
        name: "Bash",
        arguments: { command: "sh hello.sh", description: "Run the greeting script" },
        expect: { result_contains: "hello" },
      },
    ],
  },
  { type: "model", text: "", tool_calls: [read(SCRIPT, "echo hello")] },
  {
    type: "model",
    text: "",
    tool_calls: [
      {
        name: "Edit",
        arguments: { file_path: SCRIPT, old_string: "hello", new_string: "hello, probe" },
        expect: { result_contains: "has been updated" },
      },
    ],
  },
  { type: "model", text: "", tool_calls: [read(MISSING, "does not exist")] },
  {
    type: "model",
    text: "Two at once.",
    tool_calls: [read(NOTES, "probe notes"), read(SCRIPT, "hello, probe")],
  },
  { type: "model", text: "The greeting now reads hello, probe.", tool_calls: [] },
];
const SECOND_TURN: readonly ProbeStep[] = [
  { type: "user", text: "Thanks. What did the notes say?" },
  { type: "model", text: "They said: probe notes.", tool_calls: [] },
];

// A Bash output past the harness's 30,000-byte limit (twelve bytes a line), so the build measures the stored form,
// the file saved beside the session and the request the next turn carries (GAPS `persisted-output`).
const LONG_OUTPUT_LINES = 3000;
const LONG_OUTPUT_TURN: readonly ProbeStep[] = [
  { type: "user", text: "Print the notes three thousand times." },
  {
    type: "model",
    text: "Printing.",
    tool_calls: [
      {
        name: "Bash",
        arguments: {
          command: `yes 'probe notes' | head -n ${LONG_OUTPUT_LINES}`,
          description: "Print the notes three thousand times",
        },
        expect: { result_contains: "probe notes" },
      },
    ],
  },
  { type: "model", text: "Printed.", tool_calls: [] },
];

// The greet skill's description edited mid-session by the model, so the resume after it recomputes a listing whose
// entry differs from the session's skill_listing row (GAPS `listings`): what the harness sends then is measured here.
const GREET_DESCRIBED_ANEW: ToolCall = {
  name: "Edit",
  arguments: {
    file_path: "{workspace}/.claude/skills/greet/SKILL.md",
    old_string: "description: Greets the probe",
    new_string: "description: Greets the probe by name",
  },
  expect: { result_contains: "has been updated" },
};
// The counts the description turn's replies report, against the 1200 and 40 every other reply reports, so the
// budget rows after its batches are measured over a context that grows past the turn's prompt, falls under it,
// and grows again under its peak (GAPS `token-budget`).

// The read's count, above the turn before's last reply.
const GROWN_USAGE: Metrics = {
  input_tokens: 1500,
  output_tokens: 40,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  reasoning_tokens: 0,
};

// The edit's count, below that reply.
const SHRUNK_USAGE: Metrics = { ...GROWN_USAGE, input_tokens: 1000 };

// The second read's count, between the two.
const REGROWN_USAGE: Metrics = { ...GROWN_USAGE, input_tokens: 1300 };

const DESCRIPTION_TURN: readonly ProbeStep[] = [
  { type: "user", text: "Make the greet skill say it greets by name." },
  {
    type: "model",
    text: "Reading the skill first.",
    tool_calls: [read("{workspace}/.claude/skills/greet/SKILL.md", "Greets the probe")],
    usage: GROWN_USAGE,
  },
  {
    type: "model",
    text: "Editing the skill's description.",
    tool_calls: [GREET_DESCRIBED_ANEW],
    usage: SHRUNK_USAGE,
  },
  {
    type: "model",
    text: "Checking the edit.",
    tool_calls: [read("{workspace}/.claude/skills/greet/SKILL.md", "Greets the probe by name")],
    usage: REGROWN_USAGE,
  },
  { type: "model", text: "The skill now says it greets by name.", tool_calls: [] },
];

function placementFiles(_placement: Placement): readonly ProbeFile[] {
  return PLACEMENT_FILES;
}

function repositoryFiles(_placement: Placement): readonly ProbeFile[] {
  return REPOSITORY_FILES;
}

// The auto-memory file lives under the home where the request layout lays it, by the project root of the tree the
// harness runs in (a plain workspace is its own); this member carries the other skill.
function filesWithMemory(placement: Placement): readonly ProbeFile[] {
  return [
    ...WORKSPACE_FILES,
    TALLY_SKILL,
    { root: "home", path: memoryPathAt(placement), text: MEMORY_TEXT },
  ];
}

function read(path: string, expect: string): ToolCall {
  return { name: "Read", arguments: { file_path: path }, expect: { result_contains: expect } };
}

/** The suites, each a whole session: the plain run, the same run with a skill described anew, with a memory file, over a repository with a history, compacted, and with a Bash output past the limit. */
export const PROBE: readonly ProbeSuite[] = [
  {
    name: "fresh-session",
    files: placementFiles,
    steps: [...FIRST_TURN, ...SECOND_TURN],
  },
  {
    name: "skill-description-changed",
    files: placementFiles,
    steps: [...FIRST_TURN, ...DESCRIPTION_TURN, ...SECOND_TURN],
  },
  {
    name: "with-memory",
    files: filesWithMemory,
    steps: [...FIRST_TURN, ...SECOND_TURN],
  },
  {
    name: "with-repository",
    files: repositoryFiles,
    repository: REPOSITORY,
    steps: [...FIRST_TURN, ...SECOND_TURN],
  },
  {
    name: "after-compaction",
    files: placementFiles,
    steps: [
      ...FIRST_TURN,
      ...SECOND_TURN,
      { type: "compact" },
      {
        type: "model",
        text: "Summary: the notes say probe notes; the greeting was fixed.",
        tool_calls: [],
      },
      { type: "user", text: "And after the summary, what is left to do?" },
      { type: "model", text: "Nothing is left.", tool_calls: [] },
    ],
  },
  {
    name: "long-output",
    files: placementFiles,
    steps: [...LONG_OUTPUT_TURN, ...SECOND_TURN],
  },
];
