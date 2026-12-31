// The plug-in's own members of the writer's suite, written through this plug-in and resumed live by a build like the
// shared budget's: sessions in this harness's own row shapes, which no other harness's store carries.

import type { Step } from "../../../atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../atif/document/records.ts";
import type { SuiteMembers } from "../../../profile/probe/suite/records.ts";
import { agentStep, at, document, userStep } from "../../../profile/probe/suite/util.ts";
import { INLINE_TOOLS_MEMBER, STORE_VERSION } from "../harness/records.ts";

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
// every definition it sends is the binary's own (GAPS `tool-order`); the writer rechains the row and gives it the
// session's identity.
const SNAPSHOT_ROW = {
  parentUuid: null,
  isSidechain: false,
  type: "attachment",
  attachment: { type: "prompt_snapshot", systemPrompt: [PROMPT_SECTION], tools: [UNKNOWN_TOOL] },
  uuid: "00000000-0000-4000-8000-0000000000a1",
  timestamp: at(1),
  userType: "external",
  // The build resumes the member headless (`-p`), whose rows the harness stamps `sdk-cli`; the derive reads the
  // entrypoint back off the rows into the billing metadata, so the planted row says what the live rows say.
  entrypoint: "sdk-cli",
  cwd: "/home/user/project",
  sessionId: "00000000-0000-4000-8000-0000000000a0",
  version: STORE_VERSION,
  gitBranch: "main",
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

/** One exchange under a snapshot row without ToolSearch, so the profile keeps the inline-all tool list, every deferred tool's definition in it. */
export const INLINE_TOOLS: SuiteMembers[string] = {
  trajectory: document("probe-inline-tools", [
    userStep("Say hello."),
    SNAPSHOT_STEP,
    agentStep("Hello."),
  ]),
  turn: { type: "user", text: "Say it again." },
};

/** The plug-in's members by name, in the order a build runs them after the shared budget. */
export const suite: SuiteMembers = { [INLINE_TOOLS_MEMBER]: INLINE_TOOLS };
