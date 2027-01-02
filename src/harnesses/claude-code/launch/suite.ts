// The plug-in's own members of the writer's suite, written through this plug-in and resumed live by a build like the
// shared budget's: sessions in this harness's own row shapes, which no other harness's store carries.

import { upperFirst } from "es-toolkit";
import type { AtifTrajectory, Step } from "../../../atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../atif/document/records.ts";
import type { SuiteMembers } from "../../../profile/probe/suite/records.ts";
import {
  agentStep,
  at,
  document,
  toolAction,
  userStep,
} from "../../../profile/probe/suite/util.ts";
import type { JsonObject } from "../../../shared/json.ts";
import { INLINE_TOOLS_MEMBER, STORE_VERSION } from "../harness/records.ts";
import { reminder } from "../request/blocks.ts";

// The member holding a turn's results and the rows the harness renders after them (GAPS `result-reminders`).
const RESULT_REMINDERS_MEMBER = "result-reminders";

// The member holding a Bash output past the harness's limit (GAPS `persisted-output`).
const LONG_OUTPUT_MEMBER = "long-output";

// A Bash output past the 30,000-byte limit, ten bytes a line: the writer saves it beside the session and stores
// the persisted block, which the live resume sends as stored, so the build pins the cut, the note and the path.
const LONG_OUTPUT_LINES = 3100;
const LONG_OUTPUT_TEXT = Array.from(
  { length: LONG_OUTPUT_LINES },
  (_line, index) => `note ${String(index + 1).padStart(4, "0")}`,
).join("\n");

// The identity every planted row carries; the writer rechains the row and gives it the session's own. The build
// resumes a member headless (`-p`), whose rows the harness stamps `sdk-cli`; the derive reads the entrypoint back
// off the rows into the billing metadata, so a planted row says what the live rows say.
const ROW_IDENTITY = {
  isSidechain: false,
  userType: "external",
  entrypoint: "sdk-cli",
  cwd: "/home/user/project",
  sessionId: "00000000-0000-4000-8000-0000000000a0",
  version: STORE_VERSION,
  gitBranch: "main",
} as const;

// The prompt the snapshot row replays, one section, so the live prompt block is this text and not the string's.
const PROMPT_SECTION = "\nYou are an agent working with the user toward their goals.\n";

// The one tool the row names: a name the binary does not know, which it drops, so the row has tools (an empty list
// reads as none and keeps tool search on) and names none of the string's.
const UNKNOWN_TOOL = {
  name: "verbatim_unknown_tool",
  description: "A tool the harness does not know, as the row says.",
  schema: {
    name: "verbatim_unknown_tool",
    description: "A tool the harness does not know, as the row says.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
};

// A snapshot row without ToolSearch naming no tool of the string's, so the resume runs with tool search off and
// every definition it sends is the binary's own (GAPS `tool-order`).
const SNAPSHOT_ROW = {
  parentUuid: null,
  type: "attachment",
  attachment: { type: "prompt_snapshot", systemPrompt: [PROMPT_SECTION], tools: [UNKNOWN_TOOL] },
  uuid: "00000000-0000-4000-8000-0000000000a1",
  timestamp: at(1),
  ...ROW_IDENTITY,
};

// The step the reader gives a prompt_snapshot row: the harness's own, no content, the row its retained record.
const SNAPSHOT_STEP: Step = {
  source: "system",
  extensions: {
    [VERBATIM_EXTENSION_NAMESPACE]: {
      record: { entries: [{ line: 2, before: [], row: SNAPSHOT_ROW }] },
    },
  },
};

// The four notes one turn reads, each result in the Read tool's `cat -n` form, whose leading spaces the fold trims
// off the last result alone.
const NOTES_DIR = "/home/user/project/notes";
const NOTE_NAMES = ["alpha", "beta", "gamma", "delta"] as const;
const NOTE_RESULT = (name: string): string =>
  `     1\t# ${upperFirst(name)}\n     2\t\n     3\tThe ${name} note.`;

// The budget row the harness persists after a batch of results, rendered system-side and spelled bare as a fable
// session stores it: a resume keeps it bare inside the last result under the reminders layout and re-renders it
// as the system turn under the others (GAPS `result-reminders`).
const BUDGET_ROW_TEXT = "<total_tokens>14990000 tokens left</total_tokens>";

// The two rows the harness renders on the user's side after the results, worded as 2.1.358 words them for a
// made-up file: the file-changed notice, which the resume folds into the last result, and the nested CLAUDE.md,
// which it sends as a text block of its own after the results under the system-turn layouts and folds under the
// reminders layout (GAPS `result-reminders`).
const EDITED_FILE = `${NOTES_DIR}/alpha.md`;
const EDITED_SNIPPET = "     1\t# Alpha\n     2\t\n     3\tThe first note, edited.";
const EDITED_NOTICE = reminder(
  [
    [
      `Note: ${EDITED_FILE} was modified, either by the user or by a linter. Don't tell the user this, since they are already aware.`,
      " This change was intentional, so make sure to take it into account as you proceed (ie. don't revert it unless the user asks you to).",
      " So that you don't need to re-read the file, here's the result of running `cat -n` on a snippet of the edited file:",
    ].join(""),
    EDITED_SNIPPET,
  ].join("\n"),
);
const NESTED_FILE = `${NOTES_DIR}/CLAUDE.md`;
const NESTED_CONTENT = "# Notes\n\nKeep every note under ten lines.\n";
const NESTED_MEMORY = reminder(
  `Contents of ${NESTED_FILE} (project instructions, checked into the codebase):\n\n${NESTED_CONTENT}`,
);

// A row the harness rendered on `role`'s side, as its step reads: the text as the step's one part, the record
// keeping the fragment's form alone (a bare string, the empty string).
function renderedRowStep(
  uuid: string,
  line: number,
  attachment: JsonObject,
  text: string,
  role: "user" | "system",
): Step {
  return {
    source: "system",
    content: [{ type: "text", text }],
    extensions: {
      [VERBATIM_EXTENSION_NAMESPACE]: {
        record: {
          entries: [
            {
              line,
              before: [],
              row: {
                parentUuid: null,
                type: "attachment",
                attachment,
                uuid,
                timestamp: at(line - 1),
                rendered: [{ content: "" }],
                renderedRole: role,
                ...ROW_IDENTITY,
              },
            },
          ],
        },
      },
    },
  };
}

/**
 * The suite's document with its steps timed as this store's rows time them: a response keeps its start and its
 * end; any other step's row carries one time, read back as the step's start, so the member passes the walk whole
 * (the shared builder gives every step an end).
 */
export function rowTimed(trajectory: AtifTrajectory): AtifTrajectory {
  return {
    ...trajectory,
    trajectories: trajectory.trajectories.map((entry) => ({
      ...entry,
      steps: entry.steps.map(({ end_time, ...step }) =>
        step.source === "agent" && end_time !== undefined ? { ...step, end_time } : step,
      ),
    })),
  };
}

/** One exchange under a snapshot row without ToolSearch, so the profile keeps the inline-all tool list, every deferred tool's definition in it. */
export const INLINE_TOOLS: SuiteMembers[string] = {
  trajectory: rowTimed(
    document("probe-inline-tools", [userStep("Say hello."), SNAPSHOT_STEP, agentStep("Hello.")]),
  ),
  turn: { type: "user", text: "Say it again." },
};

/**
 * Four Read results, then a bare budget row, a file-changed notice and a nested CLAUDE.md row, so the live resume
 * pins where each goes: under the system-turn layouts the budget a system turn, the notice inside the last result
 * and the memory a block of its own after it; under the reminders layout all three inside the last result, the
 * budget bare.
 */
export const RESULT_REMINDERS: SuiteMembers[string] = {
  trajectory: rowTimed(
    document("probe-result-reminders", [
      userStep("Read the four notes."),
      agentStep(
        "Reading all four.",
        NOTE_NAMES.map((name, index) =>
          toolAction(
            `call-${index + 1}`,
            "Read",
            { file_path: `${NOTES_DIR}/${name}.md` },
            NOTE_RESULT(name),
          ),
        ),
      ),
      renderedRowStep(
        "00000000-0000-4000-8000-0000000000b1",
        3,
        { type: "total_tokens_reminder", text: BUDGET_ROW_TEXT },
        BUDGET_ROW_TEXT,
        "system",
      ),
      renderedRowStep(
        "00000000-0000-4000-8000-0000000000b2",
        4,
        { type: "edited_text_file", filename: EDITED_FILE, snippet: EDITED_SNIPPET },
        EDITED_NOTICE,
        "user",
      ),
      renderedRowStep(
        "00000000-0000-4000-8000-0000000000b3",
        5,
        {
          type: "nested_memory",
          path: NESTED_FILE,
          content: { path: NESTED_FILE, type: "Project", content: NESTED_CONTENT },
        },
        NESTED_MEMORY,
        "user",
      ),
      agentStep("All four read."),
    ]),
  ),
  turn: { type: "user", text: "Which note is longest?" },
};

/** One Bash result past the limit, written persisted, so the live resume pins that the block goes out as stored. */
export const LONG_OUTPUT: SuiteMembers[string] = {
  trajectory: rowTimed(
    document("probe-long-output", [
      userStep("Number the notes."),
      agentStep("Numbering them.", [
        toolAction(
          "call-1",
          "Bash",
          { command: `seq -f 'note %04g' ${LONG_OUTPUT_LINES}`, description: "Number the notes" },
          LONG_OUTPUT_TEXT,
        ),
      ]),
      agentStep("Numbered."),
    ]),
  ),
  turn: { type: "user", text: "How many notes are there?" },
};

/** The plug-in's members by name, in the order a build runs them after the shared budget. */
export const suite: SuiteMembers = {
  [INLINE_TOOLS_MEMBER]: INLINE_TOOLS,
  [RESULT_REMINDERS_MEMBER]: RESULT_REMINDERS,
  [LONG_OUTPUT_MEMBER]: LONG_OUTPUT,
};
