// The probe OpenCode is driven through: one suite whose session touches each record kind the store has, in this
// harness's own tool names and argument keys. The files are what the sandbox lays down first: in the workspace the
// placement file, a skill the listing names, and the note the tools read and edit; under the OS home's XDG config
// directory the memory file the prompt quotes. Each glob call's pattern matches one file: the harness's glob is
// `rg --files` with no sort, and ripgrep's parallel walk orders sibling files by a thread race, run to run.

import type { ProbeSuite } from "../../../profile/probe/runner/records.ts";

const NOTE = "probe note\n";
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

/**
 * Two suite members: a fresh session through every tool kind, a second user turn, a compaction, a turn after it,
 * whose request carries the checkpoint the harness built, and a second compaction, whose prompt asks to update
 * that checkpoint; and a shorter session under a placement whose instruction files and skill differ in name and
 * text, so a derived request that cloned the first placement's text instead of reading the placement would differ
 * there, with a tool call in the exchange its compaction keeps, so the turn after it shows the kept call as the
 * harness serializes it.
 */
export const PROBE: readonly ProbeSuite[] = [
  {
    name: "session",
    files: () => [
      {
        root: "workspace",
        path: "AGENTS.md",
        text: "# Probe placement\n\nAlways answer in one line.\n",
      },
      {
        root: "osHome",
        path: ".config/opencode/AGENTS.md",
        text: "# Probe memory\n\nThe user prefers short answers.\n",
      },
      {
        root: "workspace",
        path: ".opencode/skill/probe-skill/SKILL.md",
        text: "---\nname: probe-skill\ndescription: A probe skill that marks the session\n---\n\nSay probe-skill when asked.\n",
      },
      { root: "workspace", path: "notes.txt", text: NOTE },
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
      {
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
  },
  {
    name: "other-placement",
    files: () => [
      {
        root: "workspace",
        path: "AGENTS.md",
        text: "# Other placement\n\nPrefer bullet lists.\n",
      },
      {
        root: "osHome",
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
  },
];
