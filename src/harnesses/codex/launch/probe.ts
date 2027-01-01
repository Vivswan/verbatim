// The probe codex-cli 0.180.0 is driven through: a workspace with an AGENTS.md, a notes file, a skill, and an
// image, a home with its own AGENTS.md (Codex's user-level instructions, the nearest thing it has to a memory
// file), and a session that reads, fails, edits, views, takes one more turn, then compacts. The second suite
// changes only what the harness reads from the placement (another skill, other instructions), so a derivation
// that cloned those blocks from the first would be caught. It ends on a compaction of its own: a build under the
// launcher's own provider measures a compaction per suite, and a provider compacting remotely passes both over.
// The tool names are the ones the binary offered the recorder: exec_command and view_image; the probe's files are
// text, so view_image sees an SVG, which this version refuses, and the call exercises the tool's refusal, never an
// image part.

import type { ProbeFile, ProbeStep, ProbeSuite } from "../../../profile/probe/runner/records.ts";

const PIXEL_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1"/></svg>\n';

const FILES: readonly ProbeFile[] = [
  { root: "workspace", path: "AGENTS.md", text: "# Notes project\n\nAnswer in one line.\n" },
  { root: "workspace", path: "notes.txt", text: "first note line\n" },
  { root: "workspace", path: "pixel.svg", text: PIXEL_SVG },
  {
    root: "workspace",
    path: ".agents/skills/greet/SKILL.md",
    text: "---\nname: greet\ndescription: Greets the user by name.\n---\n\nSay hello by name.\n",
  },
  { root: "home", path: "AGENTS.md", text: "# Notes user instructions\n\nBe brief.\n" },
];

const OTHER_FILES: readonly ProbeFile[] = [
  { root: "workspace", path: "AGENTS.md", text: "# Other project\n\nAnswer with a list.\n" },
  { root: "workspace", path: "notes.txt", text: "another note line\n" },
  {
    root: "workspace",
    path: ".agents/skills/farewell/SKILL.md",
    text: "---\nname: farewell\ndescription: Says goodbye by name.\n---\n\nSay goodbye by name.\n",
  },
  { root: "home", path: "AGENTS.md", text: "# Other user instructions\n\nBe thorough.\n" },
];

const OTHER_STEPS: readonly ProbeStep[] = [
  { type: "user", text: "Read notes.txt and tell me what it says." },
  {
    type: "model",
    text: "Reading it.",
    tool_calls: [
      {
        name: "exec_command",
        arguments: { cmd: "cat {workspace}/notes.txt" },
        expect: { result_contains: "another note line" },
      },
    ],
  },
  { type: "model", text: "The note says: another note line.", tool_calls: [] },
  { type: "user", text: "Thanks." },
  { type: "model", text: "You are welcome.", tool_calls: [] },
  { type: "compact" },
  {
    type: "model",
    text: "Summary: the user asked about notes.txt, which reads 'another note line', and said thanks.",
    tool_calls: [],
  },
];

/** Two suites: the full budget in one session, and the same shape over other placement files. */
export const PROBE: readonly ProbeSuite[] = [
  {
    name: "notes",
    files: () => FILES,
    steps: [
      { type: "user", text: "Read notes.txt and tell me what it says." },
      {
        type: "model",
        text: "Reading it.",
        tool_calls: [
          {
            name: "exec_command",
            arguments: { cmd: "cat {workspace}/notes.txt" },
            expect: { result_contains: "first note line" },
          },
        ],
      },
      {
        type: "model",
        text: "",
        tool_calls: [
          {
            name: "exec_command",
            arguments: { cmd: "cat {workspace}/missing.txt" },
            expect: { result_contains: "Process exited with code 1" },
          },
        ],
      },
      {
        type: "model",
        text: "",
        tool_calls: [
          {
            name: "exec_command",
            arguments: { cmd: "printf 'edited\\n' > {workspace}/notes.txt" },
            expect: { result_contains: "Process exited with code 0" },
          },
          {
            name: "view_image",
            arguments: { path: "{workspace}/pixel.svg" },
            expect: { result_contains: "unable to process image" },
          },
        ],
      },
      {
        type: "model",
        text: "The note said: first note line. I replaced it with: edited.",
        tool_calls: [],
      },
      { type: "user", text: "What does notes.txt say now?" },
      { type: "model", text: "It says: edited.", tool_calls: [] },
      { type: "compact" },
      {
        type: "model",
        text: "Summary: the user asked about notes.txt, which read 'first note line' and now reads 'edited'.",
        tool_calls: [],
      },
    ],
  },
  {
    name: "other-notes",
    files: () => OTHER_FILES,
    steps: OTHER_STEPS,
  },
];
