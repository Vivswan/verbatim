// The probe OpenCode is driven through: one suite whose session touches each record kind the store has, in this
// harness's own tool names and argument keys. The files are what the sandbox lays down first: in the workspace the
// placement file, a skill the listing names, and the note the tools read and edit; under the user home's XDG config
// directory the memory file the prompt quotes.

import type { ModelStep, ProbeFile, ProbeSuite } from "../../../profile/probe/runner/records.ts";
import { type EditTool, wireOf } from "../harness/records.ts";

const NOTE = "probe note\n";
// What git needs to see a repository at the workspace (setup.c, is_git_directory): a HEAD naming a ref, and the
// objects and refs directories, each held by one file since the laying makes no empty directory. The session
// member's workspace is one, so its git line reads `yes` live and derived alike, and a fence whose image lacks
// git shows in the gate.
const GIT_PLACEHOLDER: readonly ProbeFile[] = [
  { root: "workspace", path: ".git/HEAD", text: "ref: refs/heads/main\n" },
  { root: "workspace", path: ".git/objects/.keep", text: "" },
  { root: "workspace", path: ".git/refs/.keep", text: "" },
];
const SUMMARY = [
  "## Objective",
  "- Read notes.txt and report what it says.",
  "",
  "## Requirements",
  "- (none)",
  "",
  "## Decisions",
  "- (none)",
  "",
  "## Work State",
  "### Completed",
  "- Read notes.txt, ran the shell, and edited the note.",
  "",
  "### Active",
  "- (none)",
  "",
  "### Blocked",
  "- (none)",
  "",
  "## Next Move",
  "1. (none)",
  "",
  "## Relevant Files",
  "- `notes.txt`: the note the user asked about",
  "",
  "## Important Context",
  "- (none)",
].join("\n");

// The one edit of the note, through the tool the harness offers under the model: `edit` with its old and new
// strings, or `patch` with the same change in the grammar the tool's description gives.
const EDIT_STEPS: Readonly<Record<EditTool, ModelStep>> = {
  edit: {
    type: "model",
    text: "",
    tool_calls: [
      {
        name: "edit",
        arguments: {
          path: "{workspace}/notes.txt",
          oldString: "probe note",
          newString: "probe note, edited",
        },
        expect: { result_contains: "Edited notes.txt" },
      },
    ],
  },
  patch: {
    type: "model",
    text: "",
    tool_calls: [
      {
        name: "patch",
        arguments: {
          patchText:
            "*** Begin Patch\n*** Update File: {workspace}/notes.txt\n@@\n-probe note\n+probe note, edited\n*** End Patch",
        },
        expect: { result_contains: "Success. Updated the following files" },
      },
    ],
  },
};

// The first member: a fresh session through every tool kind, two compactions, the edit through the model's tool.
function sessionSuite(editStep: ModelStep): ProbeSuite {
  return {
    name: "session",
    files: () => [
      {
        root: "workspace",
        path: "AGENTS.md",
        text: "# Probe placement\n\nAlways answer in one line.\n",
      },
      {
        root: "userHome",
        path: ".config/opencode/AGENTS.md",
        text: "# Probe memory\n\nThe user prefers short answers.\n",
      },
      {
        root: "workspace",
        path: ".opencode/skill/probe-skill/SKILL.md",
        text: "---\nname: probe-skill\ndescription: A probe skill that marks the session\n---\n\nSay probe-skill when asked.\n",
      },
      { root: "workspace", path: "notes.txt", text: NOTE },
      ...GIT_PLACEHOLDER,
    ],
    steps: [
      { type: "user", text: "Read notes.txt and tell me what it says." },
      {
        type: "model",
        text: "Reading it.",
        tool_calls: [
          {
            name: "read",
            arguments: { path: "{workspace}/notes.txt" },
            expect: { result_contains: "probe note" },
          },
        ],
      },
      {
        type: "model",
        text: "",
        tool_calls: [
          {
            name: "shell",
            arguments: { command: "printf probe-shell" },
            expect: { result_contains: "probe-shell" },
          },
        ],
      },
      editStep,
      {
        type: "model",
        text: "",
        tool_calls: [
          {
            name: "skill",
            arguments: { id: "probe-skill" },
            expect: { result_contains: "probe-skill" },
          },
        ],
      },
      {
        type: "model",
        text: "",
        tool_calls: [
          {
            name: "read",
            arguments: { path: "{workspace}/missing.txt" },
            expect: { result_contains: "File not found" },
          },
        ],
      },
      { type: "model", text: "The note says: probe note.", tool_calls: [] },
      { type: "user", text: "Now list the directory and read the note again." },
      {
        type: "model",
        text: "Listing.",
        tool_calls: [
          {
            name: "glob",
            arguments: { pattern: "*.txt" },
            expect: { result_contains: "notes.txt" },
          },
          {
            name: "read",
            arguments: { path: "{workspace}/notes.txt" },
            expect: { result_contains: "probe note, edited" },
          },
        ],
      },
      { type: "model", text: "Done.", tool_calls: [] },
      { type: "user", text: "Thanks." },
      { type: "model", text: "You are welcome.", tool_calls: [] },
      { type: "compact" },
      { type: "model", text: SUMMARY, tool_calls: [] },
      { type: "user", text: "Thanks again." },
      { type: "model", text: "Any time.", tool_calls: [] },
      { type: "compact" },
      { type: "model", text: SUMMARY, tool_calls: [] },
    ],
  };
}

// The second member: a shorter session under another placement, a call in the exchange its compaction keeps.
const OTHER_PLACEMENT: ProbeSuite = {
  name: "other-placement",
  files: () => [
    {
      root: "workspace",
      path: "AGENTS.md",
      text: "# Other placement\n\nPrefer bullet lists.\n",
    },
    {
      root: "userHome",
      path: ".config/opencode/AGENTS.md",
      text: "# Other memory\n\nThe user likes detail.\n",
    },
    {
      root: "workspace",
      path: ".opencode/skill/other-skill/SKILL.md",
      text: "---\nname: Other Skill\ndescription: Another skill, for the second placement\n---\n\nSay other-skill when asked.\n",
    },
    { root: "workspace", path: "notes.txt", text: NOTE },
  ],
  steps: [
    { type: "user", text: "What does notes.txt say?" },
    {
      type: "model",
      text: "Reading it.",
      tool_calls: [
        {
          name: "read",
          arguments: { path: "{workspace}/notes.txt" },
          expect: { result_contains: "probe note" },
        },
      ],
    },
    { type: "model", text: "It says: probe note.", tool_calls: [] },
    { type: "user", text: "Thanks." },
    {
      type: "model",
      text: "",
      tool_calls: [
        {
          name: "glob",
          arguments: { pattern: "*.txt" },
          expect: { result_contains: "notes.txt" },
        },
      ],
    },
    { type: "model", text: "You are welcome.", tool_calls: [] },
    { type: "compact" },
    { type: "model", text: SUMMARY, tool_calls: [] },
    { type: "user", text: "Thanks again." },
    { type: "model", text: "Any time.", tool_calls: [] },
  ],
};

/**
 * Two suite members: a fresh session through every tool kind, a second user turn, a compaction, a turn after it,
 * whose request carries the checkpoint the harness built, and a second compaction, whose prompt asks to update
 * that checkpoint; and a shorter session under a placement whose instruction files and skill differ in name and
 * text, so a derived request that cloned the first placement's text instead of reading the placement would differ
 * there, with a tool call in the exchange its compaction keeps, so the turn after it shows the kept call as the
 * harness serializes it. The edit step calls the tool the harness offers under the model.
 */
export function probe(model: string): readonly ProbeSuite[] {
  return [sessionSuite(EDIT_STEPS[wireOf(model).editTool]), OTHER_PLACEMENT];
}
