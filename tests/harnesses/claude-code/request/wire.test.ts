// The wire messages composed from the steps as the harness normalizes its rows for the API (wire.ts): which rows
// await a response, the order of parallel calls' results, a call without a result, the three layouts, and what a
// ToolSearch result carries on resume; then the body a turn sends whatever rows its steps were read from, the
// several-block and several-result rows among them. A drift in the rendered request here is exactly the diff
// `request --check` would print.

import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { deleteInUnsafe, updateInUnsafe } from "@thi.ng/paths";
import { omit } from "es-toolkit";
import type { Blobs } from "../../../../src/atif/document/blobs.ts";
import { rootTrajectory, stepIdAt } from "../../../../src/atif/document/model.ts";
import type { Action, Step } from "../../../../src/atif/document/records.ts";
import type {
  ApiRequestBlobRow,
  ApiRequestRow,
  AttachmentRow,
  Block,
  Row,
  StoreRow,
} from "../../../../src/harnesses/claude-code/harness/records.ts";
import { deriveRequest } from "../../../../src/harnesses/claude-code/request/derive.ts";
import {
  type ComposedMessage,
  composeMessages,
  type Layout,
  sentForms,
  type TurnAttachment,
  turnControlOf,
} from "../../../../src/harnesses/claude-code/request/wire.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { mainFileRows, writeRows } from "../../../../src/harnesses/claude-code/session/write.ts";
import { messageHash } from "../../../../src/harnesses/claude-code/store/hash.ts";
import { recordOf as storeRecordOf } from "../../../../src/harnesses/claude-code/store/retained.ts";
import type {
  Placement,
  SessionDocument,
  Turn,
} from "../../../../src/harnesses/contract/records.ts";
import { LONG_STEPS } from "../../../../src/profile/probe/suite/long.ts";
import { agentStep, toolAction, userStep } from "../../../../src/profile/probe/suite/util.ts";
import { WITH_IMAGE } from "../../../../src/profile/probe/suite/with-image.ts";
import { anthropic } from "../../../../src/request/anthropic.ts";
import type { Request } from "../../../../src/request/records.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../../src/shared/json.ts";
import { edited } from "../../census/record-contract.ts";
import {
  attachmentStep,
  COMPACTION_PROMPT,
  conversation,
  derive,
  FORKED_SESSION,
  FULL_SESSION,
  FULL_TREE,
  filledProfile,
  foreignDocument,
  fullHomeWith,
  kept,
  LISTING_ATTACHMENTS,
  OWN_ROWS_SESSION,
  oneBlockSession,
  PER_TURN_CONTROL_HOME,
  PER_TURN_CONTROL_SESSION,
  PIECES,
  PNG_BLOBS,
  PNG_PART,
  pendingDocument,
  placementsUnder,
  profile,
  profileWithControl,
  reference,
  referenceBlock,
  remindersProfile,
  rowsOf,
  SESSION_ID,
  SESSION_MODEL,
  SEVERAL_BLOCK_SESSION,
  search,
  suiteDocument,
  TOOL_LOADED,
  TRAILING_TEXT_HOME,
  TRAILING_TEXT_SESSION,
  textBlock,
  texts,
  UNCOMMITTED_STOP,
  UNFINISHED_AGENT_NOTIFICATION,
  WORKSPACE,
  withResultRow,
  withRowsBeforeCompaction,
  withScratch,
  withSteps,
  withTextAfterResult,
  wrapped,
  writeChecked,
} from "../harness/fixtures.ts";

// The full fixture's background agent rides on every resume as its notification, the seam newline on it where the
// turn's text follows (GAPS `resume-announcements`).
const UNFINISHED = `${UNFINISHED_AGENT_NOTIFICATION}\n`;

import { recordOf, withAction, withRecord, withStep } from "../harness/refusal-cases.ts";

// The compaction prompt as a one-turn history gets it: without the sentence on the summarization request
// itself, which the harness adds at two user turns or more.
const COMPACTION_PROMPT_ONE_TURN =
  "CRITICAL: Respond with TEXT ONLY. Do NOT call any tools.\n\nSummarize the conversation so far in a <summary> block.\n\n6. All user messages: List them.";

test("an action no content part names still sends its tool_use, as the writer stores it", async () => {
  const foreign = foreignDocument();
  const [main] = foreign.trajectory.trajectories;
  if (main === undefined) throw new Error("the fixture lost its trajectory");

  const bare = {
    ...foreign,
    trajectory: {
      ...foreign.trajectory,
      trajectories: [
        {
          ...main,
          steps: [
            main.steps[0] ?? { source: "user" as const },
            {
              source: "agent" as const,
              start_time: "2026-03-04T10:00:01Z",
              content: [{ type: "text" as const, text: "Counting." }],
              actions: [
                {
                  action_id: "call_bare",
                  name: "Bash",
                  arguments: { command: "wc -l notes.txt" },
                  output: [{ type: "text" as const, text: "1 notes.txt" }],
                },
              ],
            },
          ],
        },
      ],
    },
  };
  await withScratch((home) => {
    const request = derive(
      bare,
      { type: "user", text: "Next." },
      { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE },
      {},
    );
    const [, response, result] = request.messages ?? [];
    expect(response?.parts.map((part) => part.type)).toEqual(["text", "tool_call"]);
    expect(result?.parts[0]).toMatchObject({ type: "tool_result", call_id: "call_bare" });
  });
});

// The steps a suite member would carry, with the actions of one step given the harness's row records.
function withActionRows(
  steps: readonly Step[],
  at: number,
  lines: readonly (number | undefined)[],
): Step[] {
  // A result row as the reader retains it: the chain fields, its block without the content the step carries.
  const recorded = (action: Action, k: number): Action => {
    const line = lines[k];
    if (line === undefined) return action;

    const row: StoreRow = {
      parentUuid: `row-${k - 1}`,
      isSidechain: false,
      type: "user",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: action.action_id }] },
      uuid: `row-${k}`,
      timestamp: "2026-01-02T10:00:02.000Z",
      sessionId: SESSION_ID,
      cwd: WORKSPACE,
      version: "2.1.358",
      gitBranch: "",
      userType: "external",
      entrypoint: "sdk-cli",
    };

    return { ...action, extensions: kept(row, [], line) as Action["extensions"] };
  };

  return updateInUnsafe(steps, [at, "actions"], (actions: readonly Action[] = []) =>
    actions.map(recorded),
  );
}

// Measured on the probe's session after its own /compact: the command rows the harness writes in the user's voice
// are user rows its resume never answers, so no synthetic response parts them from the turn.
test("the harness's own command rows in user steps, the caveat, the command, and its output, await no response, each alone and together; a person's prompt does", async () => {
  const foreign = foreignDocument();
  const rows = [
    userStep(
      "<local-command-caveat>The command below was run directly in Claude Code, not sent to you as a request, and its output goes straight to the user. It's recorded here as context for later messages.</local-command-caveat>",
    ),
    userStep(
      "<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n            <command-args></command-args>",
    ),
    userStep("<local-command-stdout>Compacted (ctrl+o to see full summary)</local-command-stdout>"),
  ];
  await withScratch((scratch) => {
    const { placement } = placementsUnder(scratch);
    const turn: Turn = { type: "user", text: "Next." };
    const steps = foreign.trajectory.trajectories[0]?.steps.slice(0, 4) ?? [];
    for (const tail of [...rows.map((row) => [row]), rows]) {
      const quiet = withSteps(foreign, [...steps, ...tail]);
      const messages = derive(quiet, turn, placement, {}).messages ?? [];
      expect(JSON.stringify(messages)).not.toContain("No response requested.");
      expect(texts(messages.at(-2)).slice(-tail.length - 1)).toEqual([
        ...tail.map((row) => `${textOf(row)}\n`),
        "Next.",
      ]);
    }

    const asked = withSteps(foreign, [...steps, userStep("Also count the words.")]);
    expect(JSON.stringify(derive(asked, turn, placement, {}).messages)).toContain(
      "No response requested.",
    );
    // A person's words beside, between, or inside the harness's wrappers are the person's.
    for (const text of [
      `${textOf(rows[2])}\nWhy does this differ from\n${textOf(rows[2])}`,
      "<command-name>/compact</command-name>\nWhy are the arguments empty?\n<command-message>compact</command-message>\n<command-args></command-args>",
      "<command-name>Which closing tag goes here?</command-args>",
    ]) {
      const quoted = withSteps(foreign, [...steps, userStep(text)]);
      expect(JSON.stringify(derive(quoted, turn, placement, {}).messages)).toContain(
        "No response requested.",
      );
    }
  });
});

function textOf(step: Step | undefined): string {
  const [part] = step?.content ?? [];

  return part?.type === "text" ? part.text : "";
}

// Prompts of the person's that open like the harness's own text, or carry no text at all, with the blob the image names.
const PERSONS_PROMPTS: readonly Step[] = [
  userStep("<div>Fix this tag</div>"),
  { source: "user", content: [PNG_PART] },
  // A command row the harness wrote, with an image the person put beside it: the person's.
  {
    source: "user",
    content: [
      { type: "text", text: "<local-command-stdout>Compacted</local-command-stdout>" },
      PNG_PART,
    ],
  },
];

// Only the command rows the probe measured are the harness's own: a tagged or image-only prompt of the person's is
// answered before the next turn, in a plain history and in one that ends in a compaction.
test("a person's prompt that opens with a tag or carries no text awaits a response, after a compaction too", async () => {
  const foreign = foreignDocument();
  await withScratch((scratch) => {
    const { placement } = placementsUnder(scratch);
    const turn: Turn = { type: "user", text: "Next." };
    const steps = foreign.trajectory.trajectories[0]?.steps ?? [];
    for (const prompt of PERSONS_PROMPTS) {
      const plain = { ...withSteps(foreign, [...steps.slice(0, 4), prompt]), blobs: PNG_BLOBS };
      const messages = derive(plain, turn, placement, {}).messages ?? [];
      expect(texts(messages.at(-3))).toEqual(["No response requested."]);
      expect(texts(messages.at(-2)).at(-1)).toBe("Next.");

      // Right after the fixture's compaction (its fifth step), the prompt joins the summary's message and is
      // answered before the next turn.
      const compacted = { ...withSteps(foreign, [...steps.slice(0, 5), prompt]), blobs: PNG_BLOBS };
      const after = derive(compacted, turn, placement, {}).messages ?? [];
      const summary = steps[4]?.compaction?.summary ?? "";
      const joined = after.at(-4)?.parts.at(-1);
      expect(summary).not.toBe("");
      expect(texts(after.at(-4))[0]).toStartWith(summary);
      expect(texts(after.at(-3))).toEqual(["No response requested."]);
      const seen = joined?.type === "text" ? joined.text : joined?.type;
      const last = prompt.content?.at(-1);
      expect(seen).toBe(last?.type === "text" ? last.text : "image");
    }
  });
});

// The same classification decides the situation after the harness's own compaction: such a prompt answered after it
// makes the next turn one more turn, not a reopening with the date and attribution again.
test("a tagged or image-only prompt after the harness's own compaction is a turn of the person's: the next turn reopens nothing", async () => {
  const document = withRowsBeforeCompaction(await readSession(FULL_SESSION), LISTING_ATTACHMENTS);
  await withScratch((home) => {
    const placement = { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE };
    const steps = document.trajectory.trajectories[0]?.steps ?? [];
    for (const prompt of PERSONS_PROMPTS) {
      const continued = {
        ...withSteps(document, [...steps, prompt, agentStep("Fixed.")]),
        blobs: new Map([...document.blobs, ...PNG_BLOBS]) as Blobs,
      };
      const request = derive(continued, { type: "user", text: "Next." }, placement, {
        model: SESSION_MODEL,
      });
      expect(texts(request.messages?.at(-1))).toEqual([UNFINISHED, "Next."]);
      expect(JSON.stringify(request.messages)).not.toContain("Attribution for git commits");
    }
  });
});

// The build's two runs once disagreed on the order of two parallel reads' results: the harness sends them in the
// order it wrote their rows, which is the order the calls finished.
test("parallel calls' results follow the rows' order where the actions carry one, the call order where they carry none, and one without a row sits at the last recorded line as the writer places it, ties in call order", async () => {
  const steps = [
    userStep("Read both."),
    agentStep("Two at once.", [
      toolAction("call-1", "read_file", { path: "a.txt" }, "alpha\n"),
      toolAction("call-2", "read_file", { path: "b.txt" }, "beta\n"),
      toolAction("call-3", "read_file", { path: "c.txt" }, "gamma\n"),
    ]),
    agentStep("All read."),
  ];
  await withScratch((scratch) => {
    const { placement } = placementsUnder(scratch);
    const turn: Turn = { type: "user", text: "Next." };
    const resultsOf = (document: SessionDocument): string[] =>
      (derive(document, turn, placement, {}).messages?.[2]?.parts ?? []).map((part) =>
        part.type === "tool_result" ? part.call_id : part.type,
      );
    expect(resultsOf(suiteDocument("probe-order", steps))).toEqual(["call-1", "call-2", "call-3"]);
    expect(resultsOf(suiteDocument("probe-order", withActionRows(steps, 1, [9, 8, 7])))).toEqual([
      "call-3",
      "call-2",
      "call-1",
    ]);
    // An edit added call-3 to a recorded response: its row lands at the recorded results' last line, after them.
    expect(
      resultsOf(suiteDocument("probe-order", withActionRows(steps, 1, [9, 8, undefined]))),
    ).toEqual(["call-2", "call-1", "call-3"]);
    // One added first lands at that line too, before the recorded result there, by call order.
    expect(
      resultsOf(suiteDocument("probe-order", withActionRows(steps, 1, [undefined, 8, 9]))),
    ).toEqual(["call-2", "call-1", "call-3"]);
  });
});

// Measured on the with-image member as the store carries it (its image output dropped): the harness strips a call
// no result answers, and its compaction leaves out the response after that call.
test("a call without a result goes without its tool_use block; the compaction after it leaves out the response that followed and sends the prompt alone", async () => {
  const carried: SessionDocument = {
    trajectory: deleteInUnsafe(WITH_IMAGE.trajectory, [
      "trajectories",
      0,
      "steps",
      1,
      "actions",
      0,
      "output",
    ]),
    blobs: new Map(),
  };
  await withScratch((scratch) => {
    const { placement } = placementsUnder(scratch);
    const next = derive(carried, WITH_IMAGE.turn, placement, {});
    expect(next.messages?.[1]?.parts.map((part) => part.type)).toEqual(["text"]);
    expect(texts(next.messages?.[2])).toEqual(["A single dot."]);

    const compact = derive(carried, { type: "compact" }, placement, {});
    // A session the harness opens gets the date alone with its compaction, after the prompt.
    expect(compact.messages?.map((message) => texts(message)[0]?.slice(0, 14))).toEqual([
      "What is in dot",
      "Looking at it.",
      "CRITICAL: Resp",
      "Today's date i",
    ]);
    const marked = compact.messages?.[1]?.parts[0];
    expect(marked?.type === "text" ? marked.extras?.cache_control : undefined).toEqual({
      type: "ephemeral",
    });
  });
});

// Measured on five compactions: the long member's final response stays out of the compaction request and the prompt
// joins the last results; a user turn after the last call sends the whole history and the prompt on its own.
test("the compaction request leaves out the response after the last call's results unless a user turn followed that call", async () => {
  await withScratch((scratch) => {
    const { placement } = placementsUnder(scratch);
    const tidy = derive(
      suiteDocument("probe-long", LONG_STEPS),
      { type: "compact" },
      placement,
      {},
    );
    // The date the opening compaction carries follows the prompt's message.
    const last = tidy.messages?.at(-2);
    expect(
      last?.parts.map((part) => (part.type === "tool_result" ? part.call_id : part.type)),
    ).toEqual(["call-5", "call-6", "text"]);
    expect(texts(last).at(-1)).toBe(COMPACTION_PROMPT_ONE_TURN);
    expect(texts(tidy.messages?.at(-1))[0]).toStartWith("Today's date is");
    expect(JSON.stringify(tidy.messages)).not.toContain("The notes are tidy.");

    const continued = derive(
      suiteDocument("probe-long-continued", [
        ...LONG_STEPS,
        userStep("Again."),
        agentStep("Done."),
      ]),
      { type: "compact" },
      placement,
      {},
    );
    expect(texts(continued.messages?.at(-2))).toEqual([COMPACTION_PROMPT]);
    expect(JSON.stringify(continued.messages)).toContain("The notes are tidy.");
    expect(texts(continued.messages?.at(-3))).toEqual(["Done."]);
  });
});

// A session the harness wrote: `call` answered, the budget row it persisted after the result, then its response.
function withBudgetRow(
  call: Action = toolAction("call_1", "Read", { file_path: "/w/a" }, "line\t"),
): SessionDocument {
  const steps: Step[] = [
    userStep("Read it."),
    agentStep("Reading.", [call]),
    attachmentStep(
      "b1",
      { type: "total_tokens_reminder", text: PIECES.budget },
      PIECES.budget,
      "system",
    ),
    agentStep("Done."),
  ];

  return suiteDocument("budget-doc", steps);
}

function blockTexts(message: { content: readonly Block[] }): string[] {
  return message.content.map((block) =>
    typeof block.text === "string" ? block.text : JSON.stringify(block.content),
  );
}

// Under the reminders layout a turn's reminders of both sides form one list of wrapped blocks before the text with
// no newline among them, the block before the text takes the seam newline, a system-side row after a tool result
// rides inside that result's trimmed content, and no system message is sent; under system turns the same pieces
// split as before.
test("the reminders layout: one wrapped list before the text, the seam newline on its last block, a budget row folded into the result it follows, no system message; system turns split the same pieces, bare or each in a reminder", () => {
  const main = rootTrajectory(withBudgetRow().trajectory);
  const attachment = (side: TurnAttachment["side"], text: string): TurnAttachment => ({
    side,
    blocks: [textBlock(text) as Block],
    origins: [{ from: "injected", kind: "reminder" }],
  });
  const turnOf = () => ({
    kind: "user" as const,
    text: "Next.",
    queued: [],
    attachments: [
      attachment("system", PIECES.budget),
      attachment("system", PIECES.date),
      attachment("prompt", wrapped(PIECES.attribution)),
    ],
  });

  const reminders = composeMessages(main, new Map(), "reminders", "all", { turnOf }).messages;
  expect(reminders.map((message) => message.role)).toEqual([
    "user",
    "assistant",
    "user",
    "assistant",
    "user",
  ]);
  expect(blockTexts(reminders[2] as ComposedMessage)).toEqual([
    JSON.stringify(`line\n\n${wrapped(PIECES.budget)}`),
  ]);
  expect(blockTexts(reminders[4] as ComposedMessage)).toEqual([
    wrapped(PIECES.budget),
    wrapped(PIECES.date),
    `${wrapped(PIECES.attribution)}\n`,
    "Next.",
  ]);

  const systemTurns = composeMessages(main, new Map(), "system-turns", "all", { turnOf }).messages;
  expect(systemTurns.map((message) => message.role)).toEqual([
    "user",
    "assistant",
    "user",
    "system",
    "assistant",
    "user",
    "system",
  ]);
  expect(blockTexts(systemTurns[2] as ComposedMessage)).toEqual([JSON.stringify("line\t")]);
  expect(blockTexts(systemTurns[3] as ComposedMessage)).toEqual([PIECES.budget]);
  expect(blockTexts(systemTurns[5] as ComposedMessage)).toEqual([
    `${wrapped(PIECES.attribution)}\n`,
    "Next.",
  ]);
  expect(blockTexts(systemTurns[6] as ComposedMessage)).toEqual([
    `${PIECES.budget}\n\n${PIECES.date}`,
  ]);

  // The wrapped system turns (measured under claude-sonnet-5) carry the same pieces, each in a reminder.
  const wrappedTurns = composeMessages(main, new Map(), "wrapped-system-turns", "all", {
    turnOf,
  }).messages;
  expect(wrappedTurns.map((message) => message.role)).toEqual(
    systemTurns.map((message) => message.role),
  );
  expect(blockTexts(wrappedTurns[2] as ComposedMessage)).toEqual([JSON.stringify("line\t")]);
  expect(blockTexts(wrappedTurns[3] as ComposedMessage)).toEqual([wrapped(PIECES.budget)]);
  expect(blockTexts(wrappedTurns[5] as ComposedMessage)).toEqual([
    `${wrapped(PIECES.attribution)}\n`,
    "Next.",
  ]);
  expect(blockTexts(wrappedTurns[6] as ComposedMessage)).toEqual([
    `${wrapped(PIECES.budget)}\n\n${wrapped(PIECES.date)}`,
  ]);
});

// A ToolSearch result as the harness sends it on resume, measured in the fence on hand-authored sessions at
// 2.1.353 (fable, the three 5-5 strings, sonnet-4-5) and on a real session by the field tier: each reference
// naming a tool the run lacks goes, `Tool loaded.` follows the message's results once per result still referencing
// a tool, and a result emptied that way says so in one text; the session's own run had every tool it referenced.
const REFERENCES_REMOVED = "[Tool references removed - tools no longer available]";

const RUN_TOOLS: ReadonlySet<string> = new Set(["WebFetch", "WebSearch", "Read"]);

function resultOf(id: string, content: JsonValue): Block {
  return { type: "tool_result", tool_use_id: id, content } as Block;
}

test("a ToolSearch result goes out with the references the run has and `Tool loaded.` after the message's results, one per result still referencing a tool; an emptied result says so; the session's own run keeps every reference", () => {
  const read = toolAction("read_1", "Read", { file_path: "/w/a" }, "line");
  const cases: readonly [string, readonly Action[], readonly Block[]][] = [
    [
      "one reference",
      [search("s1", [reference("WebFetch")])],
      [resultOf("s1", [referenceBlock("WebFetch")]), textBlock(TOOL_LOADED) as Block],
    ],
    [
      "two references, one text",
      [search("s1", [reference("WebFetch"), reference("WebSearch")])],
      [
        resultOf("s1", [referenceBlock("WebFetch"), referenceBlock("WebSearch")]),
        textBlock(TOOL_LOADED) as Block,
      ],
    ],
    [
      "an unknown name goes, the known stays",
      [search("s1", [reference("WebFetch"), reference("NoSuchTool")])],
      [resultOf("s1", [referenceBlock("WebFetch")]), textBlock(TOOL_LOADED) as Block],
    ],
    [
      "every reference gone: the removal text, no loaded text",
      [search("s1", [reference("NoSuchTool")])],
      [resultOf("s1", [textBlock(REFERENCES_REMOVED)])],
    ],
    [
      "every reference gone beside a text: the text stands alone",
      [search("s1", [reference("NoSuchTool"), { type: "text", text: "Loaded one." }])],
      [resultOf("s1", [textBlock("Loaded one.")])],
    ],
    [
      "a batch with a Read: the text after both results",
      [search("s1", [reference("WebFetch")]), read],
      [
        resultOf("s1", [referenceBlock("WebFetch")]),
        resultOf("read_1", "line"),
        textBlock(TOOL_LOADED) as Block,
      ],
    ],
    [
      "two searches in a batch: two texts after both results",
      [search("s1", [reference("WebFetch")]), search("s2", [reference("WebSearch")])],
      [
        resultOf("s1", [referenceBlock("WebFetch")]),
        resultOf("s2", [referenceBlock("WebSearch")]),
        textBlock(TOOL_LOADED) as Block,
        textBlock(TOOL_LOADED) as Block,
      ],
    ],
  ];
  for (const [name, actions, content] of cases) {
    const steps = [userStep("Load it."), agentStep("Searching.", actions), agentStep("Done.")];
    const main = rootTrajectory(suiteDocument("search-doc", steps).trajectory);
    const [, , results] = composeMessages(main, new Map(), "system-turns", RUN_TOOLS).messages;
    expect(results?.content, name).toEqual(content);
    // The message renders the step once a text rides beside its one result, as the wire's own rule reads it.
    const step = stepIdAt(main, 1);
    expect(results?.origin, name).toEqual(
      content.length === 1 ? { from: "action", step, action: "s1" } : { from: "step", step },
    );
    expect(results?.blockOrigins, name).toEqual(
      content.map((block) =>
        block.type === "text" ? { from: "injected", kind: "tool-loaded" } : undefined,
      ),
    );
  }

  // The session's own run, which wrote its request index, had every tool its results reference.
  const steps = [
    userStep("Load it."),
    agentStep("Searching.", [search("s1", [reference("NoSuchTool")])]),
    agentStep("Done."),
  ];
  const main = rootTrajectory(suiteDocument("search-doc", steps).trajectory);
  const [, , own] = composeMessages(main, new Map(), "system-turns", "all").messages;
  expect(own?.content).toEqual([
    resultOf("s1", [referenceBlock("NoSuchTool")]),
    textBlock(TOOL_LOADED) as Block,
  ]);

  // Under the reminders layout a budget row after such a result rides as a wrapped block after the loaded text,
  // not inside the result (sonnet-4-5); under system turns it is the system turn after the message.
  const withBudget = rootTrajectory(
    withBudgetRow(search("s1", [reference("WebFetch")])).trajectory,
  );
  const [, , folded] = composeMessages(withBudget, new Map(), "reminders", RUN_TOOLS).messages;
  expect(folded?.content).toEqual([
    resultOf("s1", [referenceBlock("WebFetch")]),
    textBlock(TOOL_LOADED) as Block,
    textBlock(wrapped(PIECES.budget)) as Block,
  ]);
  const [, , , turn] = composeMessages(withBudget, new Map(), "system-turns", RUN_TOOLS).messages;
  expect(turn?.role).toBe("system");
  expect(turn?.content).toEqual([textBlock(PIECES.budget) as Block]);
});

// A profile whose turn body shows the reminders layout opens a document from elsewhere with the pieces as wrapped
// blocks of the user message in the harness's row order, the budget after the skills, the files regenerated, the
// task reminder before the budget once ten assistant rows stand, and no system message.
test("a reminders-layout profile opens a document from elsewhere as wrapped blocks in row order, the files regenerated, the task reminder before the budget at ten assistant rows", async () => {
  await withScratch((scratch) => {
    writeFileSync(join(scratch, "CLAUDE.md"), "# Project\n\nBe brief.\n");
    const { placement } = placementsUnder(scratch);
    const turn = { type: "user", text: "Next." } as const;

    const nine = deriveRequest(
      conversation(8),
      remindersProfile("claude-sonnet-4-5"),
      turn,
      placement,
      {},
    );
    const opening = nine.messages?.at(-1);
    // The wire role: the neutral record keeps `system` in extras, its own roles being user and assistant.
    expect(nine.messages?.map((message) => message.extras?.role ?? message.role)).not.toContain(
      "system",
    );
    expect(texts(opening).map((text) => text.slice(0, 40))).toEqual([
      wrapped(PIECES.environment).slice(0, 40),
      wrapped(PIECES.model).slice(0, 40),
      wrapped(PIECES.deferred).slice(0, 40),
      wrapped(PIECES.agents).slice(0, 40),
      wrapped(PIECES.skills).slice(0, 40),
      wrapped(PIECES.budget).slice(0, 40),
      "<system-reminder>\nCodebase and user inst",
      wrapped(PIECES.date).slice(0, 40),
      wrapped(PIECES.attribution).slice(0, 40),
      "Next.",
    ]);
    expect(texts(opening).at(-2)).toEndWith("</system-reminder>\n");
    expect(texts(opening).at(-3)).toEndWith("</system-reminder>");

    const ten = deriveRequest(
      conversation(9),
      remindersProfile("claude-sonnet-4-5"),
      turn,
      placement,
      {},
    );
    const dueTexts = texts(ten.messages?.at(-1));
    expect(dueTexts[5]).toBe(wrapped(PIECES.task));
    expect(dueTexts[6]).toBe(wrapped(PIECES.budget));
  });
});

// The seam newline is the one the merge put on the reminder before the text, and only that one goes with the fold:
// a reminder whose own text ends in a newline keeps it when the block after it is the turn's own (no seam between
// them) and the fold takes the reminder into the result.
test("a reminder ending in its own newline folds whole beside a prompt block: the fold takes back the seam the merge added, never the reminder's own newline", async () => {
  const document = await pendingDocument(UNCOMMITTED_STOP);
  const note = "<system-reminder>\nA note.\n</system-reminder>\n";
  const attachment = (side: TurnAttachment["side"], text: string): TurnAttachment => ({
    side,
    blocks: [textBlock(text) as Block],
    origins: [{ from: "injected", kind: "reminder" }],
  });
  const turnOf = () => ({
    kind: "user" as const,
    text: "And now?",
    queued: [],
    attachments: [attachment("user", note), attachment("prompt", wrapped(PIECES.attribution))],
  });

  const { messages } = composeMessages(
    rootTrajectory(document.trajectory),
    document.blobs,
    "system-turns",
    "all",
    { turnOf },
  );
  const joined = messages.at(-2);
  expect(joined?.content.map((block) => block.type)).toEqual(["tool_result", "text", "text"]);
  expect(joined?.content[0]?.content).toBe(`1\tprobe notes\n2\n\n${note}`);
  expect(joined?.content.slice(1).map((block) => block.text)).toEqual([
    `${wrapped(PIECES.attribution)}\n`,
    "And now?",
  ]);
});

const TURN: Turn = { type: "user", text: "Thanks." };

// The model string the fixture rows were written under: a derive under it keeps the responses' reasoning (GAPS
// `thinking-on-resume`), so the comparison sees every part.
const ROWS_MODEL = "example-model";

// The derive composes the document's root trajectory, so the sidechain's turn derives from a document holding the
// sidechain alone.
function sidechainOnly(document: SessionDocument): SessionDocument {
  const [, sidechain] = document.trajectory.trajectories;
  if (sidechain === undefined) throw new Error("the fixture carries a sidechain");

  return { ...document, trajectory: { ...document.trajectory, trajectories: [sidechain] } };
}

// The parts of each user message that answers a call: a result as its call's id, any other part as its kind.
function resultMessages(request: Request): string[][] {
  return (request.messages ?? [])
    .filter((message) => message.parts.some((part) => part.type === "tool_result"))
    .map((message) =>
      message.parts.map((part) => (part.type === "tool_result" ? part.call_id : part.type)),
    );
}

// The body a turn sends is composed from its steps' parts, whatever rows the steps were read from: a response read
// from one row of several blocks (GAPS several-block-row) and a result row holding several results or a text after
// its result (GAPS several-block-result-row) send what the same session read from one row per block sends, and so
// does the session `to` writes from either, whose result and turn rows the harness merges on send
// (`adjacent-user-rows`).
test("a session read from several-block rows, and the one `to` writes from it, derive the request the same session read from one row per block derives, for the main trajectory and for the sidechain", async () => {
  await withScratch(async (home) => {
    const placement: Placement = { home, userHome: home, workspace: WORKSPACE, tree: WORKSPACE };
    const own = { ...filledProfile(placement, { model: ROWS_MODEL }), model: ROWS_MODEL };
    const derive = (document: SessionDocument) => deriveRequest(document, own, TURN, placement, {});
    const several = await readSession(SEVERAL_BLOCK_SESSION);
    const control = await readSession(await oneBlockSession(join(home, "control")));
    const written = await writeChecked(several, profile(), {
      home: join(home, "written"),
      userHome: join(home, "written"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const back = await readSession(written.paths[0] ?? "");

    expect(derive(several)).toEqual(derive(control));
    expect(derive(back)).toEqual(derive(control));
    expect(derive(sidechainOnly(several))).toEqual(derive(sidechainOnly(control)));
    expect(derive(sidechainOnly(back))).toEqual(derive(sidechainOnly(control)));

    // The comparison's own control: the body carries the four-block response as four parts in the row's order,
    // the two-result row as one message of its two results, and the result with the text after it as one message.
    const kinds = (derive(several).messages ?? [])
      .filter((message) => message.role === "assistant")
      .map((message) => message.parts.map((part) => part.type));
    expect(kinds).toEqual([
      ["reasoning", "reasoning", "tool_call", "tool_call"],
      ["tool_call"],
      ["reasoning", "text"],
    ]);
    expect(resultMessages(derive(several))).toEqual([
      ["toolu_401", "toolu_402"],
      ["toolu_403", "text"],
    ]);
    expect(resultMessages(derive(sidechainOnly(several)))).toEqual([
      ["toolu_411", "toolu_412", "toolu_413"],
    ]);
  });
});

// A boundary preserves rows whole, so the live path keeps a text after a preserved result with the result; the
// turn read from that text names the row as its tail, which the compaction keeps as it keeps the result, from the
// row and from the rows `to` writes.
test("a text after a result the boundary preserves derives after the compaction, from the row and from the rows written", async () => {
  const rows = await withTextAfterResult("toolu_004", "Keep this instruction.");
  await withScratch(async (home) => {
    const placement: Placement = { home, userHome: home, workspace: WORKSPACE, tree: WORKSPACE };
    const derive = (document: SessionDocument) =>
      deriveRequest(document, filledProfile(placement), TURN, placement, {});
    const given = await readSession(await fullHomeWith(join(home, "given"), "main", rows));
    const written = await writeChecked(given, profile(), {
      home: join(home, "written"),
      userHome: join(home, "written"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const back = await readSession(written.paths[0] ?? "");

    expect(resultMessages(derive(given))).toContainEqual(["toolu_004", "text"]);
    expect(derive(back)).toEqual(derive(given));
  });
});

// The boundary right after the result row, its lists emptied: the row is not preserved and nothing answered it, so
// the live path leaves the whole row behind, the result and the text after it alike (a result is never the turn
// the harness re-sends), and what `to` writes reads back to the same document, so both derive the same.
test("a text after a result the boundary does not preserve stays behind with it on the derive, from the row and from the rows written", async () => {
  const resultRow = "00000000-0000-4000-8000-000000000019";
  const responseAfter = "00000000-0000-4000-8000-000000000020";
  const rows = (await withTextAfterResult("toolu_004", "Old instruction."))
    .filter((row) => row.uuid !== responseAfter)
    .map((row): Row => {
      if (row.type !== "system" || row.subtype !== "compact_boundary") return row;

      const { preservedMessages: _kept, ...metadata } = row.compactMetadata;

      return {
        ...row,
        logicalParentUuid: resultRow,
        compactMetadata: { ...metadata, preservedMessages: { uuids: [], allUuids: [] } },
      };
    });
  await withScratch(async (home) => {
    const placement: Placement = { home, userHome: home, workspace: WORKSPACE, tree: WORKSPACE };
    const derive = (document: SessionDocument) =>
      deriveRequest(document, filledProfile(placement), TURN, placement, {});
    const given = await readSession(await fullHomeWith(join(home, "given"), "main", rows));
    const written = await writeChecked(given, profile(), {
      home: join(home, "written"),
      userHome: join(home, "written"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const back = await readSession(written.paths[0] ?? "");

    expect(JSON.stringify(derive(given).messages)).not.toContain("Old instruction.");
    expect(resultMessages(derive(given))).toEqual([]);
    expect(derive(back)).toEqual(derive(given));
  });
});

// The Messages API lets a result leave its content out; the composer spells the omission as the file does, so the
// derived body carries no parts for it where the control, an empty list, carries an empty one.
test("a result whose content the harness left out derives with no parts, as the row is written, where an empty list derives an empty one", async () => {
  const contentless = await withResultRow("toolu_004", (row) => {
    const [result] = row.message.content as readonly JsonObject[];
    const { content: _content, ...rest } = result ?? {};

    return { ...row, message: { role: "user", content: [rest] } } as unknown as typeof row;
  });
  const emptied = await withResultRow("toolu_004", (row) => {
    const [result] = row.message.content as readonly JsonObject[];

    return {
      ...row,
      message: { role: "user", content: [{ ...result, content: [] }] },
    } as unknown as typeof row;
  });
  await withScratch(async (home) => {
    const placement: Placement = { home, userHome: home, workspace: WORKSPACE, tree: WORKSPACE };
    const derive = (document: SessionDocument) =>
      deriveRequest(document, filledProfile(placement), TURN, placement, {});
    const partsOf = (document: SessionDocument) =>
      (derive(document).messages ?? [])
        .flatMap((message) => message.parts)
        .filter((part) => part.type === "tool_result" && part.call_id === "toolu_004")
        .map((part) => ("parts" in part ? part.parts : undefined));

    const given = await readSession(await fullHomeWith(join(home, "given"), "main", contentless));
    expect(partsOf(given)).toEqual([undefined]);
    const written = await writeChecked(given, profile(), {
      home: join(home, "written"),
      userHome: join(home, "written"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    expect(derive(await readSession(written.paths[0] ?? ""))).toEqual(derive(given));

    const control = await readSession(await fullHomeWith(join(home, "control"), "main", emptied));
    expect(partsOf(control)).toEqual([[]]);
  });
});

// A fresh result (no record) spells an empty output as an empty list, in the file as on the wire: the derive before
// writing and after rereading agree, where a recorded result (the test above) keeps its own spelling both times.
// The exemplar's blanked block is no recorded omission. The several-block home carries no compaction, so no
// boundary decides what the derive keeps.
test("a fresh result with an empty output derives an empty list before writing and after rereading", async () => {
  await withScratch(async (home) => {
    const placement: Placement = { home, userHome: home, workspace: WORKSPACE, tree: WORKSPACE };
    const derive = (document: SessionDocument) =>
      deriveRequest(document, filledProfile(placement), TURN, placement, {});
    const partsOf = (document: SessionDocument) =>
      (derive(document).messages ?? [])
        .flatMap((message) => message.parts)
        .filter((part) => part.type === "tool_result" && part.call_id === "toolu_401")
        .map((part) => ("parts" in part ? part.parts : undefined));

    const recorded = await readSession(SEVERAL_BLOCK_SESSION);
    const fresh = withStep(recorded, 1, (step) =>
      withAction(step, 0, (action) => ({ ...omit(action, ["extensions"]), output: [] }) as Action),
    );
    expect(partsOf(fresh)).toEqual([[]]);
    const written = await writeChecked(fresh, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const back = await readSession(written.paths[0] ?? "");
    expect(partsOf(back)).toEqual([[]]);
    expect(derive(back)).toEqual(derive(fresh));
  });
});

// What each message carries: its role (the system turn's, which the neutral request keeps in its extras), and each
// part's text, or its kind for a part with none.
function rolesAndTexts(request: Request): [string, string[]][] {
  return (request.messages ?? []).map((message) => [
    typeof message.extras?.role === "string" ? message.extras.role : message.role,
    message.parts.map((part) => (part.type === "text" ? part.text : part.type)),
  ]);
}

// The harness's own rows as its resume sends them, measured in the fence on planted rows under claude-fable-5-1
// (GAPS synthetic-row, attachment-meta): a row flagged isApiErrorMessage is dropped and the user turn before it
// merges into the next user message with no response of the harness's own between; an unflagged synthetic row goes
// out as the assistant message it stores and closes the turn before it; a queued command rendered in the file
// replays its fragment as stored (worded apart from its prompt, so a regeneration would show), one not rendered
// goes into the system turn in its row's order, worded by its nested flag, true and false alike. The controls: the
// same session cut after a user turn draws `No response requested.` (GAPS dangling-user-turn).
test("the own-rows session derives as the harness resumes it: the flagged row dropped and its turn merged, the unflagged row sent, the queued commands by their rendering, and no response of the harness's own after a synthetic row", async () => {
  await withScratch(async (home) => {
    const placement: Placement = { home, userHome: home, workspace: WORKSPACE, tree: WORKSPACE };
    const derive = (document: SessionDocument) =>
      deriveRequest(document, filledProfile(placement), TURN, placement, {});
    const read = await readSession(OWN_ROWS_SESSION);
    const cut = (count: number): SessionDocument =>
      edited(read, ["trajectories", 0, "steps"], (steps: readonly Step[]) => steps.slice(0, count));

    const whole = rolesAndTexts(derive(read));
    expect(whole.slice(0, 7)).toEqual([
      ["user", ["Say ready."]],
      ["assistant", ["Ready."]],
      ["user", ["Now summarize.\n", "Try again."]],
      [
        "system",
        [
          [
            "[MESSAGE FROM NON-USER SOURCE - NOT USER INPUT]\nAlso note the time, as rendered.",
            "The user sent a new message while you were working:\nAnd keep it short.",
            "This is how Claude Code surfaces messages the user sends mid-turn \u2014 within the running turn, often alongside the next tool result, rather than as a separate conversation turn. Address the message above as you continue this turn.",
            "[MESSAGE FROM NON-USER SOURCE - NOT USER INPUT]\nThe notes changed on disk.",
          ].join("\n\n"),
        ],
      ],
      ["assistant", ["Ready again."]],
      ["user", ["Stop."]],
      ["assistant", ["[Request interrupted by user]"]],
    ]);
    expect(whole[7]?.[0]).toBe("user");
    expect(whole[7]?.[1].at(-1)).toBe(TURN.text);
    expect(whole.flatMap(([, texts]) => texts)).not.toContain("No response requested.");

    // Cut after the flagged row: the user turn before it merges into the new turn's message, no response between,
    // the turn's system turn after it as ever.
    const afterFlagged = rolesAndTexts(derive(cut(4)));
    expect(afterFlagged.slice(2).map(([role]) => role)).toEqual(["user", "system"]);
    expect(afterFlagged[2]?.[1][0]).toBe("Now summarize.");
    expect(afterFlagged[2]?.[1].at(-1)).toBe(TURN.text);

    // The control: cut after the user turn alone, the harness's own response stands between.
    const dangling = rolesAndTexts(derive(cut(3)));
    expect(dangling.slice(2, 4)).toEqual([
      ["user", ["Now summarize."]],
      ["assistant", ["No response requested."]],
    ]);
  });
});

// The answers the request carries for `id`: each tool_result part naming the call, as its text or kind per part and
// its error flag.
function answersTo(
  request: Request,
  id: string,
): { texts: string[] | undefined; errored: boolean }[] {
  return (request.messages ?? [])
    .flatMap((message) => message.parts)
    .flatMap((part) =>
      part.type === "tool_result" && part.call_id === id
        ? [
            {
              texts: part.parts?.map((inner) => (inner.type === "text" ? inner.text : inner.type)),
              errored: part.is_error === true,
            },
          ]
        : [],
    );
}

// On resume the harness answers a call with the first result row in the file for it, on the chain or off (GAPS
// forked-chain): on the forked home the denial, carried off the chain, answers toolu_703 at the place the chain
// holds the rerun, with its text and error flag. The control takes the branch off the record: the chain's own answers.
test("the derive answers a call with the first result row in the file for it: the forked home's denial, carried off the chain, at the place the chain holds the rerun; with that row off the record, the chain's own", async () => {
  await withScratch(async (home) => {
    const placement: Placement = { home, userHome: home, workspace: WORKSPACE, tree: WORKSPACE };
    const derive = (document: SessionDocument) =>
      deriveRequest(document, filledProfile(placement), TURN, placement, {});
    const forked = await readSession(FORKED_SESSION);
    const sent = derive(forked);
    expect(resultMessages(sent)).toEqual([["toolu_701", "toolu_702"], ["toolu_703"]]);
    expect(answersTo(sent, "toolu_703")).toEqual([
      {
        texts: [
          "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.",
        ],
        errored: true,
      },
    ]);

    const control = withStep(forked, 2, (step) =>
      withAction(step, 0, (action) => {
        const record = recordOf(action);

        return withRecord(action, {
          ...record,
          entries: (record.entries as JsonObject[]).map((entry) => ({ ...entry, before: [] })),
        });
      }),
    );
    expect(resultMessages(derive(control))).toEqual([["toolu_701", "toolu_702"], ["toolu_703"]]);
    expect(answersTo(derive(control), "toolu_703")).toEqual([
      { texts: ["removed build"], errored: false },
    ]);
  });
});

// The derive reads the rows the writer would write, as the harness reads the file, and the first result row for a
// call answers it: a carried row's block as spelled, omitted content included. A fresh result (its record gone, its
// output kept) is laid at the last line the step's rows reach, so a carried sibling riding before that line is the
// first row and answers, while one riding after the step's rows comes after the fresh row, which answers.
test("the first result row in the written file answers its call: a carried row's block as spelled, omitted content included; a fresh result or the carried sibling by where the writer lays the fresh row", async () => {
  await withScratch(async (home) => {
    const placement: Placement = { home, userHome: home, workspace: WORKSPACE, tree: WORKSPACE };
    const derive = (document: SessionDocument) =>
      deriveRequest(document, filledProfile(placement), TURN, placement, {});
    const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const chain = (over: Record<string, unknown>): Row =>
      ({
        parentUuid: null,
        isSidechain: false,
        type: "user",
        uuid: uuid(1),
        timestamp: "2026-03-04T09:00:00.000Z",
        userType: "external",
        entrypoint: "cli",
        cwd: WORKSPACE,
        sessionId: "88888888-8888-4888-8888-888888888888",
        version: "2.1.358",
        gitBranch: "main",
        ...over,
      }) as Row;
    const result = (n: number, block: Record<string, unknown>, time: string): Row =>
      chain({
        uuid: uuid(n),
        parentUuid: uuid(2),
        timestamp: time,
        message: {
          role: "user",
          content: [{ tool_use_id: "toolu_e1", type: "tool_result", ...block }],
        },
        sourceToolAssistantUUID: uuid(2),
      });
    const rows = (first: Record<string, unknown>, second: Record<string, unknown>): Row[] => [
      chain({ message: { role: "user", content: "Run it." } }),
      chain({
        type: "assistant",
        uuid: uuid(2),
        parentUuid: uuid(1),
        timestamp: "2026-03-04T09:00:01.000Z",
        apiBlockIndex: 0,
        message: {
          id: "msg_e1",
          type: "message",
          role: "assistant",
          model: "example-model",
          content: [{ type: "tool_use", id: "toolu_e1", name: "Bash", input: { command: "true" } }],
          stop_reason: "tool_use",
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      }),
      result(3, first, "2026-03-04T09:00:02.000Z"),
      result(4, second, "2026-03-04T09:00:03.000Z"),
      chain({
        type: "assistant",
        uuid: uuid(5),
        parentUuid: uuid(4),
        timestamp: "2026-03-04T09:00:04.000Z",
        apiBlockIndex: 0,
        message: {
          id: "msg_e2",
          type: "message",
          role: "assistant",
          model: "example-model",
          content: [{ type: "text", text: "Done." }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      }),
    ];
    const session = async (name: string, lines: Row[]) => {
      const path = join(
        home,
        name,
        "projects",
        "-home-example-project",
        "88888888-8888-4888-8888-888888888888.jsonl",
      );
      await writeRows(path, lines);

      return readSession(path);
    };

    // Omitted against an empty list: the first row's block goes as spelled, its content omitted.
    const omitted = await session("omitted", rows({}, { content: [] }));
    expect(answersTo(derive(omitted), "toolu_e1")).toEqual([{ texts: undefined, errored: false }]);

    // Alike: the first row off the chain answers as the chain's own does.
    const alike = await session("alike", rows({ content: "ok" }, { content: "ok" }));
    expect(resultMessages(derive(alike))).toEqual([["toolu_e1"]]);
    expect(answersTo(derive(alike), "toolu_e1")).toEqual([{ texts: ["ok"], errored: false }]);

    // A parallel call whose second call's row the edit leaves recordless: the carried sibling answering that call
    // rides before the first call's result row, or on the response after the step.
    const call = (n: number, id: string, index: number): Row =>
      chain({
        type: "assistant",
        uuid: uuid(n),
        parentUuid: uuid(n - 1),
        timestamp: "2026-03-04T09:00:01.000Z",
        apiBlockIndex: index,
        message: {
          id: "msg_p1",
          type: "message",
          role: "assistant",
          model: "example-model",
          content: [{ type: "tool_use", id, name: "Bash", input: { command: id } }],
          stop_reason: "tool_use",
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      });
    const answer = (n: number, source: number, id: string, text: string, time: string): Row =>
      chain({
        uuid: uuid(n),
        parentUuid: uuid(source),
        timestamp: time,
        message: {
          role: "user",
          content: [{ tool_use_id: id, type: "tool_result", content: text }],
        },
        sourceToolAssistantUUID: uuid(source),
      });
    const head = [
      chain({ message: { role: "user", content: "Run both." } }),
      call(2, "toolu_pa", 0),
      call(3, "toolu_pb", 1),
    ];
    const ownPa = answer(4, 2, "toolu_pa", "one", "2026-03-04T09:00:02.000Z");
    const twinPb = answer(5, 3, "toolu_pb", "no", "2026-03-04T09:00:02.500Z");
    const ownPb = answer(6, 3, "toolu_pb", "yes", "2026-03-04T09:00:03.000Z");
    const done = chain({
      type: "assistant",
      uuid: uuid(7),
      parentUuid: uuid(6),
      timestamp: "2026-03-04T09:00:04.000Z",
      apiBlockIndex: 0,
      message: {
        id: "msg_p2",
        type: "message",
        role: "assistant",
        model: "example-model",
        content: [{ type: "text", text: "Both printed." }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    });
    const freshPb = (document: SessionDocument) =>
      withStep(document, 1, (step) =>
        withAction(step, 1, (action) => withRecord(action, undefined)),
      );
    // Each result row the writer lays out, as the harness reads the file: its call and the text it answers with.
    const laidOut = (document: SessionDocument): [string, unknown][] =>
      mainFileRows(document, filledProfile(placement), placement).rows.flatMap((row) => {
        const content = isJsonObject(row.message) ? row.message.content : undefined;

        return Array.isArray(content)
          ? content.flatMap((block) =>
              isJsonObject(block) && block.type === "tool_result"
                ? [[String(block.tool_use_id), block.content] as [string, unknown]]
                : [],
            )
          : [];
      });

    const before = freshPb(await session("before", [...head, twinPb, ownPa, ownPb, done]));
    expect(laidOut(before)).toEqual([
      ["toolu_pb", "no"],
      ["toolu_pa", "one"],
      ["toolu_pb", "yes"],
    ]);
    expect(resultMessages(derive(before))).toEqual([["toolu_pa", "toolu_pb"]]);
    expect(answersTo(derive(before), "toolu_pb")).toEqual([{ texts: ["no"], errored: false }]);

    const after = freshPb(await session("after", [...head, ownPa, ownPb, twinPb, done]));
    expect(laidOut(after)).toEqual([
      ["toolu_pa", "one"],
      ["toolu_pb", "yes"],
      ["toolu_pb", "no"],
    ]);
    expect(resultMessages(derive(after))).toEqual([["toolu_pa", "toolu_pb"]]);
    expect(answersTo(derive(after), "toolu_pb")).toEqual([{ texts: ["yes"], errored: false }]);
  });
});

// The three response rows of the trailing-text home with the text row first: the control of the reorder, the
// shape the harness renders as stored.
function leadingText(rows: readonly Row[]): Row[] {
  const [prompt, callA, callB, text, ...rest] = rows;
  if (prompt === undefined || callA === undefined || callB === undefined || text === undefined) {
    throw new Error("the trailing-text home opens with a prompt and three response rows");
  }

  return [
    prompt,
    { ...text, parentUuid: prompt.uuid, apiBlockIndex: 0 } as Row,
    { ...callA, parentUuid: text.uuid, apiBlockIndex: 1 } as Row,
    { ...callB, apiBlockIndex: 2 } as Row,
    ...rest,
  ];
}

// On resume the harness renders a response's tool_use blocks after its text blocks, each group in block order, from
// one row or one per row (GAPS response-block-order).
test("a response whose text follows its calls derives with the text first, as the harness renders it on resume, from the home and from the rows written; the same response with its text first derives as read", async () => {
  await withScratch(async (home) => {
    const placement: Placement = { home, userHome: home, workspace: WORKSPACE, tree: WORKSPACE };
    const derive = (document: SessionDocument) =>
      deriveRequest(document, filledProfile(placement), TURN, placement, {});
    // Each assistant message's parts: a call as its id, any other part as its kind.
    const responseParts = (request: Request) =>
      (request.messages ?? [])
        .filter((message) => message.role === "assistant")
        .map((message) =>
          message.parts.map((part) => (part.type === "tool_call" ? part.id : part.type)),
        );
    const partKinds = (document: SessionDocument) =>
      document.trajectory.trajectories[0]?.steps[1]?.content?.map((part) => part.type);

    const given = await readSession(TRAILING_TEXT_SESSION);
    expect(partKinds(given)).toEqual(["action", "action", "text"]);
    expect(responseParts(derive(given))).toEqual([["text", "toolu_901", "toolu_902"], ["text"]]);
    expect(resultMessages(derive(given))).toEqual([["toolu_901", "toolu_902"]]);
    const written = await writeChecked(given, profile(), {
      home: join(home, "written"),
      userHome: join(home, "written"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    expect(derive(await readSession(written.paths[0] ?? ""))).toEqual(derive(given));

    const controlPath = join(home, "control", relative(TRAILING_TEXT_HOME, TRAILING_TEXT_SESSION));
    await writeRows(controlPath, leadingText(await rowsOf<Row>(TRAILING_TEXT_SESSION)));
    const control = await readSession(controlPath);
    expect(partKinds(control)).toEqual(["text", "action", "action"]);
    expect(responseParts(derive(control))).toEqual([["text", "toolu_901", "toolu_902"], ["text"]]);
  });
});

// The composer's sent forms against the harness's own request index (GAPS `batching-reminder`, `per-turn-control`,
// `pruned-requests`): a system turn a `batching_reminder_sent` row follows composes as every later request and a
// resume send it, the budget alone, and its sent-once form appends the reminder's text as the one request right
// after those results did; the system message after the first carries the per-turn control with the turn's stored
// effort; each hashes to the session's own blob. A composer that joined the text into the turn, or left the control
// to the derive, would answer no request's hash; one that sent the text on the derive would send what the harness's
// resume does not.
const BATCHING_KIND = "batching_reminder_sent";

// The texts of a message's content as the wire carries it: a bare string, or its text blocks' texts.
function textsOf(content: unknown): string[] {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];

  return content.flatMap((block) =>
    isJsonObject(block) && typeof block.text === "string" ? [block.text] : [],
  );
}

// The attachment rows of `kind` among `rows`, with the text each carries.
function attachmentTexts(rows: readonly StoreRow[], kind: string): string[] {
  return rows.flatMap((row) => {
    const attachment = (row as AttachmentRow).attachment;

    return row.type === "attachment" &&
      attachment.type === kind &&
      typeof attachment.text === "string"
      ? [attachment.text]
      : [];
  });
}

// The messages that follow a message of tool results alone, as the harness puts the budget and the reminder there.
function afterResults(messages: readonly JsonObject[]): JsonObject[] {
  return messages.flatMap((message, at) => {
    const content = message.content;
    const results =
      Array.isArray(content) &&
      content.length > 0 &&
      content.every((block) => isJsonObject(block) && block.type === "tool_result");
    const next = messages[at + 1];

    return results && next !== undefined ? [next] : [];
  });
}

// `document` without its batching reminder steps: what the composition must read as, the rows aside.
function withoutBatching(document: SessionDocument): SessionDocument {
  const steps = document.trajectory.trajectories[0]?.steps ?? [];

  return withSteps(
    document,
    steps.filter((step) => {
      const row = storeRecordOf(step)?.entries[0]?.row;

      return !(isJsonObject(row?.attachment) && row.attachment.type === BATCHING_KIND);
    }),
  );
}

// The messages `document` composes to under `layout`, role and content alone, every block and nested content included.
function composedWire(document: SessionDocument, layout: Layout): JsonObject[] {
  return composeMessages(
    rootTrajectory(document.trajectory),
    document.blobs,
    layout,
    "all",
  ).messages.map(({ role, content }) => ({ role, content }) as JsonObject);
}

test("the batching reminder's sent-once form and the per-turn control each hash to the session's blob, so every request's tail is answered; the derive sends the turn without the reminder", async () => {
  const document = await readSession(PER_TURN_CONTROL_SESSION);
  const main = rootTrajectory(document.trajectory);
  const rows = await rowsOf<StoreRow>(PER_TURN_CONTROL_SESSION);
  const requests = rows.filter((row): row is ApiRequestRow => row.type === "api-request");
  const blobs = rows.filter((row): row is ApiRequestBlobRow => row.type === "api-request-blob");
  const [batching] = attachmentTexts(rows, BATCHING_KIND);
  const [opening, afterResult] = attachmentTexts(rows, "total_tokens_reminder");
  const controlHash = blobs.find((blob) => "output_config" in blob.message)?.hash;
  if (batching === undefined || afterResult === undefined || controlHash === undefined) {
    throw new Error("the fixture lost its reminder rows or its control blob");
  }
  expect(afterResult).not.toBe(opening);

  // The two system turns after results carry the reminder once, the budget their content; no other message does.
  const composition = composeMessages(main, document.blobs, "system-turns", "all");
  const once = composition.messages.filter((message) => message.sentOnce !== undefined);
  const texts = (message: ComposedMessage): [string[], string[]] => [
    textsOf(message.content),
    textsOf(message.sentOnce),
  ];
  expect(once.map(texts)).toEqual([
    [[afterResult], [batching]],
    [[afterResult], [batching]],
  ]);
  expect(composition.messages.filter((message) => message.role === "system")).toHaveLength(4);

  // The sent-once form is the blob the requests made right after each result name last. With the profile's
  // control placed, the system message after the first carries it at the turn's stored effort and hashes to the
  // opening request's blob, so every hash every request names is answered; without it, the control blob alone is
  // unanswered, on the opening request and on the resume's, which names the whole history.
  const controlled = profileWithControl({ effort: "medium" });
  const control = turnControlOf(controlled.request.turn.body);
  if (control === undefined) throw new Error("the controlled profile shows no control");
  const placed = composeMessages(main, document.blobs, "system-turns", "all", {
    controls: {
      control,
      efforts: mainFileRows(document, controlled, {
        home: PER_TURN_CONTROL_HOME,
        workspace: WORKSPACE,
      }).efforts,
      fallback: undefined,
    },
  });
  const lastNamed = requests.map((request) => request.tail.at(-1) ?? "");
  expect(once.map((message) => sentForms(message).map(messageHash)[1])).toEqual(
    lastNamed.slice(1, 3),
  );
  const [, second] = placed.messages;
  if (second === undefined) throw new Error("the composition has no second message");
  expect(second.control).toEqual({ effort: "high" });
  expect(sentForms(second).map(messageHash)[0]).toBe(controlHash);
  const unanswered = (seen: readonly ComposedMessage[]): string[][] => {
    const forms = new Set(seen.flatMap(sentForms).map(messageHash));

    return requests.map((request) => request.tail.filter((hash) => !forms.has(hash)));
  };
  expect(unanswered(placed.seen)).toEqual([[], [], [], []]);
  expect(unanswered(composition.seen)).toEqual([[controlHash], [], [], [controlHash]]);

  // Under either layout the messages read as the same session without the reminder rows, nested result content
  // included (the reminders layout folds a system-side piece after a result into the result); the derived next
  // turn sends the budget alone after each result and the reminder's text nowhere.
  const plain = withoutBatching(document);
  expect(composedWire(document, "reminders")).toEqual(composedWire(plain, "reminders"));
  expect(composedWire(document, "system-turns")).toEqual(composedWire(plain, "system-turns"));
  expect(
    composeMessages(main, document.blobs, "reminders", "all").seen.flatMap(sentForms),
  ).toHaveLength(composeMessages(main, document.blobs, "reminders", "all").seen.length);
  await withScratch(async (scratch) => {
    const placement: Placement = {
      home: scratch,
      userHome: scratch,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    };
    const derived = deriveRequest(
      document,
      filledProfile(placement),
      { type: "user", text: "Next." },
      placement,
      {},
    );
    const messages = anthropic.render(derived).messages as JsonObject[];
    expect(
      afterResults(messages).map((message) => [message.role, textsOf(message.content)]),
    ).toEqual([
      ["system", [afterResult]],
      ["system", [afterResult]],
    ]);
    expect(JSON.stringify(messages)).not.toContain(batching);
  });

  // The control: a session with no such row has one form per message.
  const full = await readSession(FULL_SESSION);
  const fullForms = composeMessages(
    rootTrajectory(full.trajectory),
    full.blobs,
    "system-turns",
    "all",
  ).seen;
  expect(fullForms.length).toBeGreaterThan(0);
  expect(fullForms.flatMap(sentForms)).toHaveLength(fullForms.length);
});
