// The probe suites for agy: the files each needs in the workspace and the turns it walks, with agy's own tool
// names and argument shapes. agy's file tools take absolute paths only, so the paths carry `{workspace}`, which the
// runner fills from the sandbox before scripting the recorder. agy keeps no memory file, so no suite has one; its
// compaction is the `/compact` turn, which each suite takes before its last user turn, so the build measures a
// compaction under both placements. The second suite places different rule and skill files, so a derived request
// that cloned the first suite's placement text instead of reading the placement would differ there.

import type { ProbeFile, ProbeSuite, ToolCall } from "../../../profile/probe/runner/records.ts";

const NOTES = "alpha line\n";
const RULES = "# AGENTS.md\n\nAnswer in one short line.\n";
const SKILL =
  "---\nname: probe-skill\ndescription: A probe skill that says hello.\n---\n\n# Probe skill\n\nSay hello.\n";
const OTHER_RULES = "# GEMINI.md\n\nName the file you read.\n";
const OTHER_SKILL =
  "---\nname: zeta-skill\ndescription: A skill that sorts last by name.\n---\n\n# Zeta skill\n\nSort last.\n";

function readFile(path: string, contains: string): ToolCall {
  return { name: "read_file", arguments: { Path: path }, expect: { result_contains: contains } };
}

const FILES: readonly ProbeFile[] = [
  { root: "workspace", path: "AGENTS.md", text: RULES },
  { root: "workspace", path: ".agents/skills/probe-skill/SKILL.md", text: SKILL },
  { root: "workspace", path: "notes.txt", text: NOTES },
];

const FRESH: ProbeSuite = {
  name: "fresh",
  files: () => FILES,
  steps: [
    { type: "user", text: "Read notes.txt, run echo, write out.txt, edit it, then read both." },
    {
      type: "model",
      text: "Reading it.",
      tool_calls: [readFile("{workspace}/notes.txt", "alpha line")],
    },
    {
      type: "model",
      text: "Running it.",
      tool_calls: [
        {
          name: "run_command",
          arguments: {
            CommandLine: "echo probe-shell",
            toolSummary: "echo <probe> & \u2028\u2029",
            WaitMsBeforeAsync: 0,
          },
          expect: { result_contains: "probe-shell" },
        },
      ],
    },
    {
      type: "model",
      text: "Writing it.",
      tool_calls: [
        {
          name: "write_file",
          arguments: { Path: "{workspace}/out.txt", Content: "written by probe\n" },
          expect: { result_contains: "Created file" },
        },
      ],
    },
    {
      type: "model",
      text: "Editing it.",
      tool_calls: [
        {
          name: "edit_file",
          arguments: {
            Path: "{workspace}/out.txt",
            Target: "written by probe",
            Replacement: "edited by probe",
          },
          expect: { result_contains: "Made 1 replacement" },
        },
      ],
    },
    {
      type: "model",
      text: "Trying the missing one.",
      tool_calls: [readFile("{workspace}/missing.txt", "file does not exist")],
    },
    {
      type: "model",
      text: "Both at once.",
      tool_calls: [
        readFile("{workspace}/notes.txt", "alpha line"),
        readFile("{workspace}/out.txt", "edited by probe"),
      ],
    },
    { type: "model", text: "All done.", tool_calls: [] },
    { type: "user", text: "One more turn." },
    { type: "model", text: "Still here.", tool_calls: [] },
    { type: "compact" },
    {
      type: "model",
      text: "<summary>Read, ran, wrote, and edited; nothing is left.</summary>",
      tool_calls: [],
    },
    { type: "user", text: "After the compaction." },
    { type: "model", text: "Still here after it.", tool_calls: [] },
  ],
};

const OTHER_FILES: readonly ProbeFile[] = [
  { root: "workspace", path: "GEMINI.md", text: OTHER_RULES },
  { root: "workspace", path: ".agents/skills/zeta-skill/SKILL.md", text: OTHER_SKILL },
  { root: "workspace", path: "notes.txt", text: NOTES },
];

const OTHER_PLACEMENT: ProbeSuite = {
  name: "other-placement",
  files: () => OTHER_FILES,
  steps: [
    { type: "user", text: "Read notes.txt and the rules, then stop." },
    {
      type: "model",
      text: "Reading both.",
      tool_calls: [
        readFile("{workspace}/notes.txt", "alpha line"),
        readFile("{workspace}/GEMINI.md", "Name the file you read"),
      ],
    },
    { type: "model", text: "Read both.", tool_calls: [] },
    { type: "user", text: "One more turn." },
    { type: "model", text: "Still here.", tool_calls: [] },
    { type: "compact" },
    { type: "model", text: "<summary>Read both and stopped.</summary>", tool_calls: [] },
    { type: "user", text: "After the compaction." },
    { type: "model", text: "Still here after it.", tool_calls: [] },
  ],
};

/** The suites, in the order the profile build runs them. */
export const PROBE: readonly ProbeSuite[] = [FRESH, OTHER_PLACEMENT];
