// The wire messages composed from the steps as the harness normalizes its rows for the API (wire.ts): which rows
// await a response, the order of parallel calls' results, a call without a result, the three layouts, and what a
// ToolSearch result carries on resume; then the body a turn sends whatever rows its steps were read from, the
// several-block and several-result rows among them. A drift in the rendered request here is exactly the diff
// `request --check` would print.

import { expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { deleteInUnsafe, setInUnsafe, updateInUnsafe } from "@thi.ng/paths";
import { omit, partition } from "es-toolkit";
import type { Blobs } from "../../../../src/atif/document/blobs.ts";
import { stepIdAt } from "../../../../src/atif/document/model.ts";
import {
  type Action,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/document/records.ts";
import {
  type ApiRequestBlobRow,
  type ApiRequestRow,
  type AttachmentRow,
  type Block,
  COMPACT_BOUNDARY,
  type Row,
  type StoreRow,
} from "../../../../src/harnesses/claude-code/harness/records.ts";
import { rowTimed } from "../../../../src/harnesses/claude-code/launch/suite.ts";
import { deriveRequest } from "../../../../src/harnesses/claude-code/request/derive.ts";
import {
  type ComposedMessage,
  composeMessages,
  type Layout,
  sentForms,
  type TurnAttachment,
  turnControlOf,
  withAgentEntrypoint,
} from "../../../../src/harnesses/claude-code/request/wire.ts";
import type { AdmittedTrajectory } from "../../../../src/harnesses/claude-code/session/admitted.ts";
import { sessionPath } from "../../../../src/harnesses/claude-code/session/locate.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import {
  admitted,
  mainFileRows,
  writeRows,
} from "../../../../src/harnesses/claude-code/session/write.ts";
import { messageHash } from "../../../../src/harnesses/claude-code/store/hash.ts";
import {
  callIdsOf,
  resultIdsOf,
  recordOf as storeRecordOf,
} from "../../../../src/harnesses/claude-code/store/retained.ts";
import type {
  Placement,
  SessionDocument,
  Turn,
} from "../../../../src/harnesses/contract/records/records.ts";
import { LONG_STEPS } from "../../../../src/profile/probe/suite/long.ts";
import { agentStep, toolAction, userStep } from "../../../../src/profile/probe/suite/util.ts";
import { WITH_IMAGE } from "../../../../src/profile/probe/suite/with-image.ts";
import type { SlotValues } from "../../../../src/profile/store/records.ts";
import { anthropic } from "../../../../src/request/anthropic.ts";
import type { Message, Request } from "../../../../src/request/records.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../../src/shared/json.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { edited, without } from "../../census/record-contract.ts";
import {
  AGENT_ID,
  admittedMain,
  attachmentStep,
  boundaryStep,
  COMPACTION_PROMPT,
  COMPACTION_PROMPT_AFTER_SUMMARY,
  COMPACTION_PROMPT_AFTER_SUMMARY_BARE,
  COMPACTION_PROMPT_BARE,
  conversation,
  DELIVERED_NOTIFICATION,
  derive,
  FIXTURE_FINAL,
  FORKED_SESSION,
  FULL_SESSION,
  FULL_SLOTS,
  FULL_TREE,
  fixtureValues,
  foreignDocument,
  fullHomeWith,
  kept,
  LISTING_ATTACHMENTS,
  NOTIFICATION_REMINDER_OPENING,
  OWN_ROWS_SESSION,
  oneBlockSession,
  PER_TURN_CONTROL_HOME,
  PER_TURN_CONTROL_SESSION,
  PIECES,
  PNG_BLOBS,
  PNG_PART,
  pendingDocument,
  personRow,
  placementsUnder,
  profile,
  profileWithControl,
  reference,
  referenceBlock,
  remindersProfile,
  rowsOf,
  SEND_MESSAGE_SESSION,
  SESSION_ID,
  SESSION_MODEL,
  SEVERAL_BLOCK_SESSION,
  search,
  suiteDocument,
  TOOL_LOADED,
  TRAILING_TEXT_HOME,
  TRAILING_TEXT_SESSION,
  textBlock,
  textStep,
  texts,
  UNCOMMITTED_STOP,
  UNFINISHED_AGENT_NOTIFICATION,
  unplaced,
  WORKSPACE,
  withoutErrorDetail,
  withResultRow,
  withRowsBeforeCompaction,
  withScratch,
  withSteps,
  withTextAfterResult,
  wrapped,
  writeChecked,
} from "../harness/fixtures.ts";
import { recordOf, withAction, withRecord, withStep } from "../harness/refusal-cases.ts";

setDefaultTimeout(STORE_CAP);

// The full fixture's background agent rides on every resume as its notification, the seam newline on it where the
// turn's text follows (GAPS `resume-announcements`).
const UNFINISHED = `${UNFINISHED_AGENT_NOTIFICATION}\n`;

// The opening of the instructions reminder the derive regenerates from the placement.
const INSTRUCTIONS_REMINDER = "<system-reminder>\nCodebase and user instructions";

test("an action no content part names still sends its tool_use, as the writer stores it", async () => {
  const foreign = unplaced(foreignDocument());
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
  const foreign = unplaced(foreignDocument());
  const rows = [
    userStep(
      "<local-command-caveat>The command below was run directly in Claude Code, not sent to you as a request, and its output goes straight to the user. It's recorded here as context for later messages.</local-command-caveat>",
    ),
    userStep(
      "<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n            <command-args></command-args>",
    ),
    userStep("<local-command-stdout>Compacted (ctrl+o to see full summary)</local-command-stdout>"),
    // Arguments as typed, a bare `&` and `<` among them, which an XML parser would refuse.
    userStep(
      "<command-name>/run</command-name>\n<command-message>run</command-message>\n<command-args>a && b < c</command-args>",
    ),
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
  const foreign = unplaced(foreignDocument());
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

// Such a prompt answered after the harness's own compaction is a person's turn all the same, and the next turn still
// reads the rows since the boundary: none stand, so the reminders and the date go out again (GAPS `reopening-rows`).
test("a tagged or image-only prompt after the harness's own compaction is a turn of the person's, and the next turn still sends the reminders and the date afresh", async () => {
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
      const turn = texts(request.messages?.at(-2));
      expect(turn[0]).toStartWith("<system-reminder>\nCodebase and user instructions");
      expect(turn.slice(-2)).toEqual([UNFINISHED, "Next."]);
      expect(JSON.stringify(request.messages)).toContain("Attribution for git commits");
      expect(texts(request.messages?.at(-1))[0]).toEndWith(`Today's date is ${FULL_SLOTS.date}.`);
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
    trajectory: rowTimed(
      deleteInUnsafe(WITH_IMAGE.trajectory, [
        "trajectories",
        0,
        "steps",
        1,
        "actions",
        0,
        "output",
      ]),
    ),
    blobs: new Map(),
  };
  await withScratch((scratch) => {
    const { placement } = placementsUnder(scratch);
    const next = derive(carried, WITH_IMAGE.turn, placement, {});
    expect(next.messages?.[1]?.parts.map((part) => part.type)).toEqual(["text"]);
    expect(texts(next.messages?.[2])).toEqual(["A single dot."]);

    const compact = derive(carried, { type: "compact" }, placement, {});
    // A session the harness opens gets the date with its compaction, after the prompt; the placement holds no
    // CLAUDE.md, so no reminder leads the prompt.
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

// The plain rule, a launch's result absent (GAPS compaction-tail): the long member's final response stays out of
// the compaction request and the prompt joins the last results, while a user turn after the last call sends the
// whole history and the prompt on its own.
test("in a history without a launch, the compaction request leaves out the response after the last call's results unless a user turn followed that call", async () => {
  await withScratch((scratch) => {
    const { placement } = placementsUnder(scratch);
    const tidy = derive(
      suiteDocument("probe-long", withoutErrorDetail(LONG_STEPS)),
      { type: "compact" },
      placement,
      {},
    );
    // The date the opening compaction carries follows the prompt's message.
    const last = tidy.messages?.at(-2);
    expect(
      last?.parts.map((part) => (part.type === "tool_result" ? part.call_id : part.type)),
    ).toEqual(["call-5", "call-6", "text"]);
    expect(texts(last).at(-1)).toBe(COMPACTION_PROMPT_BARE);
    expect(texts(tidy.messages?.at(-1))[0]).toStartWith("Today's date is");
    expect(JSON.stringify(tidy.messages)).not.toContain("The notes are tidy.");

    const continued = derive(
      suiteDocument("probe-long-continued", [
        ...withoutErrorDetail(LONG_STEPS),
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

function read(id: string): Action {
  return toolAction(id, "read_file", { path: "notes.txt" }, "alpha\n");
}

// The id of the one call a fixture row makes or answers, none for any other row.
function callIdOfRow(row: StoreRow): string | undefined {
  return callIdsOf(row)[0] ?? resultIdsOf(row)[0];
}

// `rows` with the call and result rows of `call` moved to just before the first row `before` matches; a pair or a
// destination the rows lack fails the test rather than leaving the launch where it was.
function movedBefore(
  rows: readonly StoreRow[],
  call: string,
  before: (row: StoreRow) => boolean,
): StoreRow[] {
  const [pair, rest] = partition(rows, (row) => callIdOfRow(row) === call);
  const at = rest.findIndex(before);
  if (pair.length !== 2 || at === -1) {
    throw new Error(`the fixture lost the rows of ${call} or the move's destination`);
  }

  return rest.toSpliced(at, 0, ...pair);
}

// `rows` chained in file order: each row with a uuid hangs from the one before it, a boundary row logically.
function relinked(rows: readonly StoreRow[]): StoreRow[] {
  let parent: string | null = null;

  return rows.map((row) => {
    if (typeof row.uuid !== "string") return row;
    const linked: StoreRow =
      row.subtype === COMPACT_BOUNDARY
        ? { ...row, parentUuid: null, logicalParentUuid: parent }
        : { ...row, parentUuid: parent };
    parent = row.uuid;

    return linked;
  });
}

// A fixture row cloned as row `n` of the rows a case appends, before or after a boundary: a fresh uuid and time,
// `fields` over it.
function clonedRow(row: StoreRow, n: number, fields: Record<string, unknown>): StoreRow {
  return {
    ...row,
    ...fields,
    uuid: `00000000-0000-4000-8000-0000000009${String(n).padStart(2, "0")}`,
    timestamp: `2026-03-04T09:00:${String(10 + n).padStart(2, "0")}.000Z`,
  };
}

// The fixture's rows through its summary, the boundary preserving the rows `preserved` names (all of its own under
// "all"), then a turn of a prompt, a clean Bash call with its result, and a response, as a session the harness
// continued after its own compaction.
function continuedAfterBoundary(
  rows: readonly StoreRow[],
  preserved: readonly string[] | "all",
): StoreRow[] {
  const summary = rows.findIndex((row) => row.isCompactSummary === true);
  const prompt = rows.find(
    (row) =>
      row.type === "user" &&
      row.isCompactSummary !== true &&
      typeof (row.message as JsonObject).content === "string",
  );
  const call = rows.find((row) => row.type === "assistant" && callIdOfRow(row) === "toolu_003");
  const result = rows.find((row) => row.type === "user" && callIdOfRow(row) === "toolu_003");
  const text = rows.find(
    (row) => row.type === "assistant" && String((row.message as JsonObject).id) === "msg_006",
  );
  if (summary === -1 || !prompt || !call || !result || !text) {
    throw new Error("the fixture lost the summary or a row the test clones");
  }
  const kept = rows.slice(0, summary + 1).map((row) => {
    if (row.subtype !== COMPACT_BOUNDARY || preserved === "all") return row;
    const metadata = row.compactMetadata as JsonObject;
    const uuids = preserved.map((tail) => `00000000-0000-4000-8000-0000000000${tail}`);

    return {
      ...row,
      compactMetadata: {
        ...metadata,
        preservedMessages: {
          ...(metadata.preservedMessages as JsonObject),
          uuids,
          allUuids: uuids,
        },
      },
    };
  });
  const callClone = clonedRow(call, 2, {
    message: {
      ...(call.message as JsonObject),
      id: "msg_901",
      content: [
        {
          type: "tool_use",
          id: "toolu_901",
          name: "Bash",
          input: { command: "wc -l notes.txt", description: "Count the lines" },
        },
      ],
    },
  });

  return [
    ...kept,
    clonedRow(prompt, 1, { message: { role: "user", content: "Continue." } }),
    callClone,
    clonedRow(result, 3, {
      message: {
        role: "user",
        content: [
          {
            tool_use_id: "toolu_901",
            type: "tool_result",
            content: "1 notes.txt",
            is_error: false,
          },
        ],
      },
      toolUseResult: { stdout: "1 notes.txt", stderr: "", interrupted: false, isImage: false },
      sourceToolAssistantUUID: callClone.uuid,
    }),
    clonedRow(text, 4, {
      message: {
        ...(text.message as JsonObject),
        id: "msg_902",
        content: [{ type: "text", text: "Listed." }],
      },
    }),
  ];
}

// The fixture's rows before its first response, then one response of two rows: its thinking row and its final
// text row cloned under one message id, the shape the harness writes a response with a thinking block in.
function oneResponseOfTwoRows(rows: readonly StoreRow[]): StoreRow[] {
  const first = rows.findIndex((row) => row.type === "assistant");
  const thinking = rows.find((row) => {
    const message = row.message as JsonObject;
    return row.type === "assistant" && (message.content as JsonObject[])[0]?.type === "thinking";
  });
  const text = rows.find(
    (row) => row.type === "assistant" && String((row.message as JsonObject).id) === "msg_006",
  );
  if (first === -1 || !thinking || !text)
    throw new Error("the fixture lost a response row the test clones");

  return [
    ...rows.slice(0, first),
    clonedRow(thinking, 5, { message: { ...(thinking.message as JsonObject), id: "msg_903" } }),
    clonedRow(text, 6, {
      message: { ...(text.message as JsonObject), id: "msg_903" },
      apiBlockIndex: 1,
    }),
  ];
}

// `rows` with the launch's call joined to the Bash response before it as a second block, the harness's shape for
// two calls in one response: call, call, result, result, then the text.
function parallelBatch(rows: readonly StoreRow[]): StoreRow[] {
  const bashCall = rows.find((row) => row.type === "assistant" && callIdOfRow(row) === "toolu_003");
  const agentCall = rows.find(
    (row) => row.type === "assistant" && callIdOfRow(row) === "toolu_004",
  );
  const bashResult = rows.find((row) => row.type === "user" && callIdOfRow(row) === "toolu_003");
  const agentResult = rows.find((row) => row.type === "user" && callIdOfRow(row) === "toolu_004");
  if (!bashCall || !agentCall || !bashResult || !agentResult) {
    throw new Error("the fixture lost a row of its Bash or Agent round");
  }
  const joined: StoreRow = {
    ...agentCall,
    message: { ...(agentCall.message as JsonObject), id: (bashCall.message as JsonObject).id },
    apiBlockIndex: 1,
  };
  const batch = new Set([bashCall, agentCall, bashResult, agentResult]);
  const at = rows.indexOf(bashCall);
  const rest = rows.filter((row) => !batch.has(row));

  return rest.toSpliced(at, 0, bashCall, joined, bashResult, agentResult);
}

// The fixture's rows before its compaction boundary, the launch's result row carrying `result` as its toolUseResult.
function beforeBoundary(
  rows: readonly StoreRow[],
  result: JsonValue = {
    isAsync: true,
    status: "async_launched",
    agentId: AGENT_ID,
    description: "Count the notes",
  },
): StoreRow[] {
  const boundary = rows.findIndex((row) => row.subtype === COMPACT_BOUNDARY);
  if (boundary === -1) throw new Error("the fixture lost its compaction boundary");

  return rows
    .slice(0, boundary)
    .map((row) =>
      row.type === "user" && callIdOfRow(row) === "toolu_004"
        ? { ...row, toolUseResult: result }
        : row,
    );
}

// The fixture's rows before its boundary, then the person's next prompt left unanswered.
function trailingPrompt(rows: readonly StoreRow[]): StoreRow[] {
  const before = beforeBoundary(rows);
  const prompt = before.find(
    (row) => row.type === "user" && typeof (row.message as JsonObject).content === "string",
  );
  if (!prompt) throw new Error("the fixture lost its prompt rows");

  return [...before, clonedRow(prompt, 7, { message: { role: "user", content: "Thanks." } })];
}

// The full fixture's rows, `edit` applied and the chain relinked, written under `home` and read back as the harness
// reads them, so every result row keeps the fields the reader retains and the writer keeps.
async function fixtureSession(
  home: string,
  edit: (rows: readonly StoreRow[]) => readonly StoreRow[],
): Promise<SessionDocument> {
  const all = await rowsOf<StoreRow>(FULL_SESSION);
  const path = sessionPath(home, WORKSPACE, SESSION_ID);
  await writeRows(path, relinked(edit(all)));

  return readSession(path);
}

// What the compaction prompt's message joined: nothing, the results before it, or the person's unanswered prompt.
// The reminders a compaction after a boundary carries before the prompt are no row of the history.
function joinedAs(prompt: Message | undefined): "alone" | "results" | "prompt" {
  if (prompt?.parts.some((part) => part.type === "tool_result")) return "results";

  const own = texts(prompt).filter((text) => !text.startsWith(INSTRUCTIONS_REMINDER));

  return own.length > 1 ? "prompt" : "alone";
}

/** Where the instructions reminder of a compaction after a boundary sits in the prompt's message. */
type ReminderPlace = "folded" | "block" | "none";

// The reminder folds into the last tool result of the message it joins (GAPS `compaction-reminders`), as the
// harness folds a reminder into a result; before a bare prompt it is a block of its own.
function reminderPlace(prompt: Message | undefined): ReminderPlace {
  if (texts(prompt).some((text) => text.startsWith(INSTRUCTIONS_REMINDER))) return "block";

  const last = prompt?.parts.findLast((part) => part.type === "tool_result");
  const folded = (last?.parts ?? []).some(
    (inner) => inner.type === "text" && inner.text.includes(INSTRUCTIONS_REMINDER),
  );

  return folded ? "folded" : "none";
}

// The part types of the message right before `prompt` among `messages`.
function partsBefore(messages: readonly Message[], prompt: Message | undefined): readonly string[] {
  const before = prompt === undefined ? undefined : messages[messages.indexOf(prompt) - 1];

  return (before?.parts ?? []).map((part) => part.type);
}

// The shapes the gaps rows `compaction-tail` and `compaction-prompt` were measured on, each pinned to the live
// outcome: whether the final response stays, what the prompt joins, and whether the sentence is on.
test("a compaction keeps the response after a background launch's result and sends the prompt alone; the sentence on the request itself comes after a second response, never on a prompt that joins a message", async () => {
  interface Case {
    /** The shape, as the failure names it. */
    readonly name: string;

    /** The session, laid under the case's scratch home where the fixture's rows make it. */
    readonly document: (home: string) => Promise<SessionDocument>;

    /** Whether the session is the fixture's, placed at the fixture's workspace. */
    readonly fixture: boolean;

    /** The last response's text, whose presence `kept` pins. */
    readonly final: string;

    /** Whether the last response stays in the request. */
    readonly kept: boolean;

    /** What the prompt joins: nothing, the results before it, or the person's unanswered prompt. */
    readonly prompt: "alone" | "results" | "prompt";

    /** Whether the prompt carries the sentence on the request itself. */
    readonly sentence: boolean;

    /** Whether the prompt names an earlier summary, as a history holding one gets it. */
    readonly earlier: boolean;

    /** Where the instructions reminder sits after a boundary: folded into the last result's content, a block before the prompt, or nowhere. */
    readonly reminder: ReminderPlace;

    /** The slots the derive runs under, the probe's by default. */
    readonly slots?: SlotValues;

    /** The origin the prompt's message carries, where a case pins it. */
    readonly origin?: Message["origin"];

    /** The parts of the response before the prompt, where a case pins them. */
    readonly parts?: readonly string[];
  }
  const fixture = (edit: (rows: readonly StoreRow[]) => readonly StoreRow[]) => (home: string) =>
    fixtureSession(home, edit);
  // The launch's output edited after the read: the writer then drops the row's structured result, status included.
  const editedLaunch = async (home: string): Promise<SessionDocument> => {
    const read = await fixtureSession(home, (rows) => beforeBoundary(rows));
    const steps = read.trajectory.trajectories[0]?.steps ?? [];
    const at = steps.findIndex((step) =>
      (step.actions ?? []).some((action) => action.name === "Agent"),
    );
    if (at === -1) throw new Error("the fixture lost its Agent call");

    return setInUnsafe(
      read,
      ["trajectory", "trajectories", 0, "steps", at, "actions", 0, "output", 0, "text"],
      "Edited.",
    );
  };
  const suite = (id: string, steps: readonly Step[]) => () =>
    Promise.resolve(suiteDocument(id, steps));
  const cases: readonly Case[] = [
    {
      name: "a launch's result last",
      document: fixture((rows) => beforeBoundary(rows)),
      fixture: true,
      final: FIXTURE_FINAL,
      kept: true,
      prompt: "alone",
      sentence: true,
      earlier: false,
      reminder: "none",
    },
    {
      name: "the status alone names a launch",
      document: fixture((rows) => beforeBoundary(rows, { status: "async_launched" })),
      fixture: true,
      final: FIXTURE_FINAL,
      kept: true,
      prompt: "alone",
      sentence: true,
      earlier: false,
      reminder: "none",
    },
    {
      name: "isAsync alone names none",
      document: fixture((rows) => beforeBoundary(rows, { isAsync: true })),
      fixture: true,
      final: FIXTURE_FINAL,
      kept: false,
      prompt: "results",
      sentence: false,
      earlier: false,
      reminder: "none",
      // The result's message names its step once the prompt joins it, as the result alone names its call.
      origin: { from: "step", step: 13 },
    },
    {
      name: "the result's text alone names none",
      document: fixture((rows) =>
        beforeBoundary(rows, { agentId: AGENT_ID, description: "Count the notes" }),
      ),
      fixture: true,
      final: FIXTURE_FINAL,
      kept: false,
      prompt: "results",
      sentence: false,
      earlier: false,
      reminder: "none",
    },
    {
      name: "a launch's result edited after the read names none",
      document: editedLaunch,
      fixture: true,
      final: FIXTURE_FINAL,
      kept: false,
      prompt: "results",
      sentence: false,
      earlier: false,
      reminder: "none",
    },
    {
      name: "a launch mid-turn, a plain call last",
      document: fixture((rows) =>
        movedBefore(beforeBoundary(rows), "toolu_004", (row) => callIdOfRow(row) === "toolu_003"),
      ),
      fixture: true,
      final: FIXTURE_FINAL,
      kept: true,
      prompt: "alone",
      sentence: true,
      earlier: false,
      reminder: "none",
    },
    {
      name: "a launch on an earlier turn",
      document: fixture((rows) =>
        movedBefore(
          beforeBoundary(rows),
          "toolu_004",
          (row) => row.type === "assistant" && String((row.message as JsonObject).id) === "msg_002",
        ),
      ),
      fixture: true,
      final: FIXTURE_FINAL,
      kept: true,
      prompt: "alone",
      sentence: true,
      earlier: false,
      reminder: "none",
    },
    {
      name: "a launch before an unpreserved boundary",
      document: fixture((rows) => continuedAfterBoundary(rows, [])),
      fixture: true,
      final: "Listed.",
      kept: false,
      prompt: "results",
      sentence: false,
      earlier: true,
      reminder: "folded",
    },
    {
      name: "a launch preserved across a boundary",
      document: fixture((rows) => continuedAfterBoundary(rows, "all")),
      fixture: true,
      final: "Listed.",
      kept: true,
      prompt: "alone",
      sentence: true,
      earlier: true,
      reminder: "block",
    },
    {
      name: "a launch's sibling preserved, the launch not",
      document: fixture((rows) => continuedAfterBoundary(parallelBatch(rows), ["17"])),
      fixture: true,
      final: "Listed.",
      kept: false,
      prompt: "results",
      sentence: false,
      earlier: true,
      reminder: "folded",
    },
    {
      name: "a launch and its sibling both preserved",
      document: fixture((rows) =>
        continuedAfterBoundary(parallelBatch(rows), ["16", "17", "18", "19", "20"]),
      ),
      fixture: true,
      final: "Listed.",
      kept: true,
      prompt: "alone",
      sentence: true,
      earlier: true,
      reminder: "block",
    },
    {
      name: "a launch, then an unanswered prompt",
      document: fixture(trailingPrompt),
      fixture: true,
      final: FIXTURE_FINAL,
      kept: true,
      prompt: "prompt",
      sentence: false,
      earlier: false,
      reminder: "none",
    },
    {
      name: "a plain tail, two prompts",
      document: suite("probe-plain-tail", [
        userStep("Read it."),
        agentStep("Reading.", [read("c1")]),
        agentStep("Read."),
        userStep("List them."),
        agentStep("Listing.", [read("c2")]),
        agentStep("Listed."),
      ]),
      fixture: false,
      final: "Listed.",
      kept: false,
      prompt: "results",
      sentence: false,
      earlier: false,
      reminder: "none",
    },
    {
      name: "one response of two rows",
      document: fixture(oneResponseOfTwoRows),
      fixture: true,
      final: FIXTURE_FINAL,
      kept: true,
      prompt: "alone",
      sentence: false,
      earlier: false,
      reminder: "none",
      slots: { model: SESSION_MODEL },
      parts: ["reasoning", "text"],
    },
    {
      name: "one response since the boundary",
      document: suite("probe-one-response", [
        userStep("Say hi."),
        agentStep("Hi."),
        boundaryStep(),
        userStep("Continue."),
        agentStep("Continuing."),
      ]),
      fixture: false,
      final: "Continuing.",
      kept: true,
      prompt: "alone",
      sentence: false,
      earlier: true,
      reminder: "none",
    },
    {
      name: "two prompts, no tools",
      document: suite("probe-two-prompts", [
        userStep("Say hi."),
        agentStep("Hi."),
        userStep("Again."),
        agentStep("Hi again."),
      ]),
      fixture: false,
      final: "Hi again.",
      kept: true,
      prompt: "alone",
      sentence: true,
      earlier: false,
      reminder: "none",
    },
    {
      name: "an unanswered prompt last",
      document: suite("probe-unanswered", [
        userStep("Say hi."),
        agentStep("Hi."),
        userStep("Again."),
        agentStep("Hi again."),
        userStep("Thanks."),
      ]),
      fixture: false,
      final: "Hi again.",
      kept: true,
      prompt: "prompt",
      sentence: false,
      earlier: false,
      reminder: "none",
    },
  ];
  for (const { name, document, fixture: real, final, slots, origin, parts, ...expected } of cases) {
    await withScratch(async (home) => {
      const { placement, fixturePlacement } = placementsUnder(home);
      const where = real ? fixturePlacement : placement;
      const messages =
        derive(await document(home), { type: "compact" }, where, slots ?? {}).messages ?? [];
      const prompt = messages.findLast((message) => texts(message).at(-1)?.startsWith("CRITICAL"));
      const text = texts(prompt).at(-1);
      expect(
        [
          COMPACTION_PROMPT,
          COMPACTION_PROMPT_BARE,
          COMPACTION_PROMPT_AFTER_SUMMARY,
          COMPACTION_PROMPT_AFTER_SUMMARY_BARE,
        ],
        name,
      ).toContain(text ?? "");
      expect(prompt?.extras?.role ?? prompt?.role, name).toBe("user");

      const outcome = {
        kept: JSON.stringify(messages).includes(final),
        prompt: joinedAs(prompt),
        sentence: text === COMPACTION_PROMPT || text === COMPACTION_PROMPT_AFTER_SUMMARY,
        earlier:
          text === COMPACTION_PROMPT_AFTER_SUMMARY || text === COMPACTION_PROMPT_AFTER_SUMMARY_BARE,
        reminder: reminderPlace(prompt),
      };
      expect(outcome, name).toEqual(expected);
      if (origin !== undefined) expect(prompt?.origin, name).toEqual(origin);
      if (parts !== undefined) expect(partsBefore(messages, prompt), name).toEqual(parts);
    });
  }
});

// A rendered row after a response's results, by its kind and the layout (GAPS `result-reminders`, fenced resumes
// at 2.1.358): under the system-turn layouts a nested memory, an @-mentioned file, or a directory stands as a text
// block of its own after the results with no newline on it, and a row after it merges as a block too, while any
// other kind folds into the last result's content, the content trimmed at both ends (a `cat -n` result's leading
// spaces go with the fold); under the reminders layout every kind folds so (opus-4-7 and haiku-4-5).
const SPACED_RESULT = "     1\t# Delta\n     2\t\n     3\tThe delta note.\t";
const TRIMMED_RESULT = "1\t# Delta\n     2\t\n     3\tThe delta note.";
const FIRST_RESULT = "     1\t# Alpha";
const OWN_BLOCK_KINDS = ["nested_memory", "file", "directory"] as const;
const FOLDING_KINDS = ["edited_text_file", "compact_file_reference", "example_note"] as const;

// Two Read results, then one rendered user-side row per entry of `rows`, then the response.
function withRowsAfterResults(
  rows: readonly (readonly [kind: string, text: string])[],
): AdmittedTrajectory {
  const steps: Step[] = [
    userStep("Read both."),
    agentStep("Reading.", [
      toolAction("call_1", "Read", { file_path: "/w/a" }, FIRST_RESULT),
      toolAction("call_2", "Read", { file_path: "/w/b" }, SPACED_RESULT),
    ]),
    ...rows.map(([kind, text], index) =>
      attachmentStep(`row-${index}`, { type: kind }, text, "user"),
    ),
    agentStep("Done."),
  ];

  return admittedMain(suiteDocument("rows-doc", steps));
}

test("a rendered row after the results: under system turns a nested memory, file, or directory row and any row after it are blocks of their own and any other kind folds into the trimmed last result; under the reminders layout every kind folds", () => {
  const resultsOf = (
    rows: readonly (readonly [kind: string, text: string])[],
    layout: Layout,
  ): string[] => {
    const [, , message] = composeMessages(withRowsAfterResults(rows), layout, "all").messages;

    return blockTexts(message as ComposedMessage);
  };
  const edited = ["edited_text_file", "Edited."] as const;
  const nested = ["nested_memory", "Memory."] as const;

  for (const layout of ["system-turns", "wrapped-system-turns"] as const) {
    for (const kind of OWN_BLOCK_KINDS) {
      expect(resultsOf([[kind, "A note."]], layout), `${kind} under ${layout}`).toEqual([
        JSON.stringify(FIRST_RESULT),
        JSON.stringify(SPACED_RESULT),
        wrapped("A note."),
      ]);
    }
    for (const kind of FOLDING_KINDS) {
      expect(resultsOf([[kind, "A note."]], layout), `${kind} under ${layout}`).toEqual([
        JSON.stringify(FIRST_RESULT),
        JSON.stringify(`${TRIMMED_RESULT}\n\n${wrapped("A note.")}`),
      ]);
    }

    // The notice before the memory folds and the memory follows as a block; after the memory the notice is a
    // block too, the result no longer the message's last block (both orders measured under fable).
    expect(resultsOf([edited, nested], layout), `notice first under ${layout}`).toEqual([
      JSON.stringify(FIRST_RESULT),
      JSON.stringify(`${TRIMMED_RESULT}\n\n${wrapped("Edited.")}`),
      wrapped("Memory."),
    ]);
    expect(resultsOf([nested, edited], layout), `memory first under ${layout}`).toEqual([
      JSON.stringify(FIRST_RESULT),
      JSON.stringify(SPACED_RESULT),
      wrapped("Memory."),
      wrapped("Edited."),
    ]);
  }

  // Under the reminders layout every kind folds, in row order (nested_memory and directory alone and in both
  // orders with a notice under claude-opus-4-7, alone under claude-haiku-4-5).
  for (const kind of [...OWN_BLOCK_KINDS, ...FOLDING_KINDS]) {
    expect(resultsOf([[kind, "A note."]], "reminders"), `${kind} under reminders`).toEqual([
      JSON.stringify(FIRST_RESULT),
      JSON.stringify(`${TRIMMED_RESULT}\n\n${wrapped("A note.")}`),
    ]);
  }
  for (const rows of [
    [edited, nested],
    [nested, edited],
  ] as const) {
    expect(resultsOf(rows, "reminders"), rows.map(([kind]) => kind).join(" then ")).toEqual([
      JSON.stringify(FIRST_RESULT),
      JSON.stringify(`${TRIMMED_RESULT}\n\n${wrapped(rows[0][1])}\n\n${wrapped(rows[1][1])}`),
    ]);
  }
});

// A session the harness wrote: `call` answered, the budget row it persisted after the result, then its response.
function withBudgetRow(
  call: Action = toolAction("call_1", "Read", { file_path: "/w/a" }, "  line\t"),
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
  const main = admittedMain(withBudgetRow());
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

  const reminders = composeMessages(main, "reminders", "all", { turnOf }).messages;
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

  const systemTurns = composeMessages(main, "system-turns", "all", { turnOf }).messages;
  expect(systemTurns.map((message) => message.role)).toEqual([
    "user",
    "assistant",
    "user",
    "system",
    "assistant",
    "user",
    "system",
  ]);
  expect(blockTexts(systemTurns[2] as ComposedMessage)).toEqual([JSON.stringify("  line\t")]);
  expect(blockTexts(systemTurns[3] as ComposedMessage)).toEqual([PIECES.budget]);
  expect(blockTexts(systemTurns[5] as ComposedMessage)).toEqual([
    `${wrapped(PIECES.attribution)}\n`,
    "Next.",
  ]);
  expect(blockTexts(systemTurns[6] as ComposedMessage)).toEqual([
    `${PIECES.budget}\n\n${PIECES.date}`,
  ]);

  // The wrapped system turns (measured under claude-sonnet-5) carry the same pieces, each in a reminder.
  const wrappedTurns = composeMessages(main, "wrapped-system-turns", "all", {
    turnOf,
  }).messages;
  expect(wrappedTurns.map((message) => message.role)).toEqual(
    systemTurns.map((message) => message.role),
  );
  expect(blockTexts(wrappedTurns[2] as ComposedMessage)).toEqual([JSON.stringify("  line\t")]);
  expect(blockTexts(wrappedTurns[3] as ComposedMessage)).toEqual([wrapped(PIECES.budget)]);
  expect(blockTexts(wrappedTurns[5] as ComposedMessage)).toEqual([
    `${wrapped(PIECES.attribution)}\n`,
    "Next.",
  ]);
  expect(blockTexts(wrappedTurns[6] as ComposedMessage)).toEqual([
    `${wrapped(PIECES.budget)}\n\n${wrapped(PIECES.date)}`,
  ]);
});

// Under the reminders layout a stored system-side row's text goes out as its row spells it, so a bare budget row
// (the spelling a fable session stores) stays bare inside the result it follows and before a person's text and a
// wrapped one stays singly wrapped, while the turn's own pieces and a row the harness renders at request time are
// wrapped (fenced resumes of a fable-recorded session under claude-opus-4-7 and claude-haiku-4-5, GAPS
// `result-reminders`); the system-turn layouts re-render the row, bare or in a reminder, whatever it spells.
test("a stored system-side row under the reminders layout goes out as spelled, bare or singly wrapped, inside the result it follows and before a person's text, the turn's own pieces and a request-rendered row wrapped; system turns re-render it", () => {
  const budget = { type: "total_tokens_reminder", text: PIECES.budget };
  const queued = { type: "queued_command", prompt: "Also this.", isMeta: true };
  const steps: Step[] = [
    userStep("Read it."),
    agentStep("Reading.", [toolAction("call_1", "Read", { file_path: "/w/a" }, "  line\t")]),
    attachmentStep("b1", budget, PIECES.budget, "system", "bare"),
    agentStep("Done."),
    userStep("Next?"),
    attachmentStep("b2", budget, PIECES.budget, "system", "bare"),
    attachmentStep("b3", queued),
    agentStep("Noted."),
    userStep("And?"),
    attachmentStep("b4", budget, PIECES.budget, "system"),
    agentStep("Yes."),
  ];
  const main = admittedMain(suiteDocument("stored-budget-doc", steps));
  const turnOf = () => ({
    kind: "user" as const,
    text: "Go on.",
    queued: [],
    attachments: [
      {
        side: "system" as const,
        blocks: [textBlock(PIECES.date) as Block],
        origins: [{ from: "injected" as const, kind: "reminder" }],
      },
    ],
  });
  const queuedText = "[MESSAGE FROM NON-USER SOURCE - NOT USER INPUT]\nAlso this.";

  const reminders = composeMessages(main, "reminders", "all", { turnOf }).messages;
  expect(reminders.map((message) => message.role)).toEqual([
    "user",
    "assistant",
    "user",
    "assistant",
    "user",
    "assistant",
    "user",
    "assistant",
    "user",
  ]);
  expect(blockTexts(reminders[2] as ComposedMessage)).toEqual([
    JSON.stringify(`line\n\n${PIECES.budget}`),
  ]);
  expect(blockTexts(reminders[4] as ComposedMessage)).toEqual([
    PIECES.budget,
    `${wrapped(queuedText)}\n`,
    "Next?",
  ]);
  expect(blockTexts(reminders[6] as ComposedMessage)).toEqual([
    `${wrapped(PIECES.budget)}\n`,
    "And?",
  ]);
  expect(blockTexts(reminders[8] as ComposedMessage)).toEqual([
    `${wrapped(PIECES.date)}\n`,
    "Go on.",
  ]);

  for (const layout of ["system-turns", "wrapped-system-turns"] as const) {
    const spelled = (text: string): string => (layout === "system-turns" ? text : wrapped(text));
    const turns = composeMessages(main, layout, "all", { turnOf }).messages;
    expect(
      turns.map((message) => message.role),
      layout,
    ).toEqual([
      "user",
      "assistant",
      "user",
      "system",
      "assistant",
      "user",
      "system",
      "assistant",
      "user",
      "system",
      "assistant",
      "user",
      "system",
    ]);
    expect(blockTexts(turns[2] as ComposedMessage), layout).toEqual([JSON.stringify("  line\t")]);
    expect(blockTexts(turns[3] as ComposedMessage), layout).toEqual([spelled(PIECES.budget)]);
    expect(blockTexts(turns[6] as ComposedMessage), layout).toEqual([
      `${spelled(PIECES.budget)}\n\n${spelled(queuedText)}`,
    ]);
    expect(blockTexts(turns[9] as ComposedMessage), layout).toEqual([spelled(PIECES.budget)]);
    expect(blockTexts(turns[12] as ComposedMessage), layout).toEqual([spelled(PIECES.date)]);
  }
});

// The notification the harness stores when a background agent finishes, a user row whose `origin.kind` names it;
// every request sends the text inside the system-notification reminder, under every layout alike (fenced resumes of
// hand-authored rows under claude-fable-5-1, claude-opus-4-7, claude-haiku-4-5 and claude-sonnet-5; the kind alone
// draws the frame, another kind or no origin leaves the text as stored), GAPS `result-reminders`.
test("a user row whose origin kind is task-notification goes out inside the system-notification reminder under every layout; another kind or no origin goes out as stored", () => {
  const notification = DELIVERED_NOTIFICATION(AGENT_ID);
  const notificationStep = (origin: JsonObject | undefined): Step => {
    const row = { ...personRow("n1"), ...(origin === undefined ? {} : { origin }) };

    return textStep("user", notification, kept(row));
  };
  const thirdOf = (origin: JsonObject | undefined, layout: Layout): string[] => {
    const steps: Step[] = [
      userStep("Count the notes in the background."),
      agentStep("Launched the count."),
      notificationStep(origin),
      agentStep("The count finished."),
    ];
    const main = admittedMain(suiteDocument("notification-doc", steps));
    const [, , third] = composeMessages(main, layout, "all").messages;

    return blockTexts(third as ComposedMessage);
  };
  const framed = `${NOTIFICATION_REMINDER_OPENING}${notification}\n</system-reminder>`;
  const stored = { kind: "task-notification", producer: "session-task", runId: "run-1" };

  for (const layout of ["system-turns", "wrapped-system-turns", "reminders"] as const) {
    expect(thirdOf(stored, layout), layout).toEqual([framed]);
    expect(thirdOf({ kind: "task-notification" }, layout), `${layout}, the kind alone`).toEqual([
      framed,
    ]);
    expect(thirdOf({ ...stored, kind: "example-kind" }, layout), `${layout}, another kind`).toEqual(
      [notification],
    );
    expect(thirdOf(undefined, layout), `${layout}, no origin`).toEqual([notification]);
  }
});

// The order the live request showed a response's results in (`resultOrders`) is the composer's over its own, so a
// check derives a swapped batch again as the harness sent it, the folded reminder on the new last result; an entry
// whose ids are not a response's leaves its order alone.
test("a response's results compose in the live order given, the budget folded into the new last result under the reminders layout; an order naming other calls changes nothing", () => {
  const steps: Step[] = [
    userStep("Read both."),
    agentStep("Reading both.", [
      toolAction("call_1", "Read", { file_path: "/w/a" }, "  alpha\t"),
      toolAction("call_2", "Read", { file_path: "/w/b" }, "beta"),
    ]),
    attachmentStep(
      "b1",
      { type: "total_tokens_reminder", text: PIECES.budget },
      PIECES.budget,
      "system",
    ),
    agentStep("Done."),
  ];
  const main = admittedMain(suiteDocument("ordered-doc", steps));
  const batchUnder = (resultOrders: readonly (readonly string[])[]): string[] => {
    const [, , results] = composeMessages(main, "reminders", "all", { resultOrders }).messages;

    return blockTexts(results as ComposedMessage);
  };

  expect(batchUnder([])).toEqual([
    JSON.stringify("  alpha\t"),
    JSON.stringify(`beta\n\n${wrapped(PIECES.budget)}`),
  ]);
  expect(batchUnder([["call_2", "call_1"]])).toEqual([
    JSON.stringify("beta"),
    JSON.stringify(`alpha\n\n${wrapped(PIECES.budget)}`),
  ]);
  expect(batchUnder([["call_2", "call_9"]])).toEqual(batchUnder([]));

  // The derive hands the order to the composer: the derived request's results stand in it.
  const document = suiteDocument("ordered-doc", steps);
  const placement: Placement = {
    home: "/w",
    userHome: "/w",
    workspace: WORKSPACE,
    tree: WORKSPACE,
  };
  const resultsOf = (resultOrders: readonly (readonly string[])[]): string[] => {
    const derived = deriveRequest(
      document,
      ownProfile(profile()),
      { type: "user", text: "Next." },
      placement,
      fixtureValues(placement, {}),
      "resumed",
      resultOrders,
    );
    const results = (derived.messages ?? []).find((message) =>
      message.parts.some((part) => part.type === "tool_result"),
    );

    return (results?.parts ?? []).flatMap((part) =>
      part.type === "tool_result" ? [part.call_id] : [],
    );
  };
  expect(resultsOf([])).toEqual(["call_1", "call_2"]);
  expect(resultsOf([["call_2", "call_1"]])).toEqual(["call_2", "call_1"]);
});

// A ToolSearch result as the harness sends it on resume, measured in the fence on hand-authored sessions at
// 2.1.353 (fable, the three 5-5 strings, sonnet-4-5): each reference naming a tool the run lacks goes,
// `Tool loaded.` follows the message's results once per result still referencing a tool, and a result emptied that
// way says so in one text; the session's own run had every tool it referenced.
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
    const main = admittedMain(suiteDocument("search-doc", steps));
    const [, , results] = composeMessages(main, "system-turns", RUN_TOOLS).messages;
    expect(results?.content, name).toEqual(content);
    // The message renders the step once a text rides beside its one result, as the wire's own rule reads it.
    const step = stepIdAt(main.entry, 1);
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
  const main = admittedMain(suiteDocument("search-doc", steps));
  const [, , own] = composeMessages(main, "system-turns", "all").messages;
  expect(own?.content).toEqual([
    resultOf("s1", [referenceBlock("NoSuchTool")]),
    textBlock(TOOL_LOADED) as Block,
  ]);

  // Under the reminders layout a budget row after such a result rides as a wrapped block after the loaded text,
  // not inside the result (sonnet-4-5); under system turns it is the system turn after the message.
  const withBudget = admittedMain(withBudgetRow(search("s1", [reference("WebFetch")])));
  const [, , folded] = composeMessages(withBudget, "reminders", RUN_TOOLS).messages;
  expect(folded?.content).toEqual([
    resultOf("s1", [referenceBlock("WebFetch")]),
    textBlock(TOOL_LOADED) as Block,
    textBlock(wrapped(PIECES.budget)) as Block,
  ]);
  const [, , , turn] = composeMessages(withBudget, "system-turns", RUN_TOOLS).messages;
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
      ownProfile(remindersProfile("claude-sonnet-4-5")),
      turn,
      placement,
      fixtureValues(placement, { model: "claude-sonnet-4-5" }),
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
      ownProfile(remindersProfile("claude-sonnet-4-5")),
      turn,
      placement,
      fixtureValues(placement, { model: "claude-sonnet-4-5" }),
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

  const { messages } = composeMessages(admittedMain(document), "system-turns", "all", { turnOf });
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
// The sidechain as a session of its own, as the reader reads a transcript found alone: a root, hung on no call
// (the parent fields go) and with no meta file beside it (the record's meta goes).
function sidechainOnly(document: SessionDocument): SessionDocument {
  const [, sidechain] = document.trajectory.trajectories;
  if (sidechain === undefined) throw new Error("the fixture carries a sidechain");

  const header = omit(sidechain.trajectory, [
    "parent_trajectory_id",
    "parent_reason",
    "parent_action_id",
    "parent_step_id",
  ]);
  const alone = {
    ...document,
    trajectory: { ...document.trajectory, trajectories: [{ ...sidechain, trajectory: header }] },
  };

  return without(alone, [
    "trajectories",
    0,
    "trajectory",
    "extensions",
    VERBATIM_EXTENSION_NAMESPACE,
    "record",
    "meta",
  ]);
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
    const placement = placedAt(home, WORKSPACE);
    const own = { ...profile(), model: ROWS_MODEL };
    const derive = (document: SessionDocument) =>
      deriveRequest(
        document,
        ownProfile(own),
        TURN,
        placement,
        fixtureValues(placement, { model: ROWS_MODEL }),
      );
    const several = await readSession(SEVERAL_BLOCK_SESSION);
    const control = await readSession(await oneBlockSession(join(home, "control")));
    const written = await writeChecked(
      several,
      profile(),
      placedAt(join(home, "written"), WORKSPACE),
    );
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
    const placement = placedAt(home, WORKSPACE);
    const derive = (document: SessionDocument) =>
      deriveRequest(document, ownProfile(profile()), TURN, placement, fixtureValues(placement, {}));
    const given = await readSession(await fullHomeWith(join(home, "given"), "main", rows));
    const written = await writeChecked(
      given,
      profile(),
      placedAt(join(home, "written"), WORKSPACE),
    );
    const back = await readSession(written.paths[0] ?? "");
    const fromRows = derive(given);
    const fromWritten = derive(back);
    const messages = fromRows.messages ?? [];
    const call = messages.findIndex((message) =>
      message.parts.some((part) => part.type === "tool_call" && part.id === "toolu_004"),
    );
    const result = messages.findIndex((message) =>
      message.parts.some((part) => part.type === "tool_result" && part.call_id === "toolu_004"),
    );
    // The request restarts at the summary as the anchor row spells it, the preserved call right after it and then
    // its result with the text, the only result sent.
    const summary = [
      "This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.",
      "The notes say: probe notes; the folder is missing.",
    ].join("\n\n");

    expect(texts(messages[0])).toEqual([summary]);
    expect([call, result]).toEqual([1, 2]);
    expect(resultMessages(fromRows)).toEqual([["toolu_004", "text"]]);
    expect(texts(messages[result])).toEqual(["Keep this instruction."]);
    expect(texts(fromWritten.messages?.[result])).toEqual(["Keep this instruction."]);
    expect(fromWritten).toEqual(fromRows);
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

      return {
        ...setInUnsafe(row, ["compactMetadata", "preservedMessages"], { uuids: [], allUuids: [] }),
        logicalParentUuid: resultRow,
      };
    });
  await withScratch(async (home) => {
    const placement = placedAt(home, WORKSPACE);
    const derive = (document: SessionDocument) =>
      deriveRequest(document, ownProfile(profile()), TURN, placement, fixtureValues(placement, {}));
    const given = await readSession(await fullHomeWith(join(home, "given"), "main", rows));
    const written = await writeChecked(
      given,
      profile(),
      placedAt(join(home, "written"), WORKSPACE),
    );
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
    const rest = result === undefined ? {} : omit(result, ["content"]);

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
    const placement = placedAt(home, WORKSPACE);
    const derive = (document: SessionDocument) =>
      deriveRequest(document, ownProfile(profile()), TURN, placement, fixtureValues(placement, {}));
    const partsOf = (document: SessionDocument) =>
      (derive(document).messages ?? [])
        .flatMap((message) => message.parts)
        .filter((part) => part.type === "tool_result" && part.call_id === "toolu_004")
        .map((part) => ("parts" in part ? part.parts : undefined));

    const given = await readSession(await fullHomeWith(join(home, "given"), "main", contentless));
    expect(partsOf(given)).toEqual([undefined]);
    const written = await writeChecked(
      given,
      profile(),
      placedAt(join(home, "written"), WORKSPACE),
    );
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
    const placement = placedAt(home, WORKSPACE);
    const derive = (document: SessionDocument) =>
      deriveRequest(document, ownProfile(profile()), TURN, placement, fixtureValues(placement, {}));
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
    const written = await writeChecked(fresh, profile(), placedAt(home, WORKSPACE));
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
    const placement = placedAt(home, WORKSPACE);
    const derive = (document: SessionDocument) =>
      deriveRequest(document, ownProfile(profile()), TURN, placement, fixtureValues(placement, {}));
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
    const placement = placedAt(home, WORKSPACE);
    const derive = (document: SessionDocument) =>
      deriveRequest(document, ownProfile(profile()), TURN, placement, fixtureValues(placement, {}));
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
    const placement = placedAt(home, WORKSPACE);
    const derive = (document: SessionDocument) =>
      deriveRequest(document, ownProfile(profile()), TURN, placement, fixtureValues(placement, {}));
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
      mainFileRows(admitted(document, placement.workspace), profile(), placement).rows.flatMap(
        (row) => {
          const content = isJsonObject(row.message) ? row.message.content : undefined;

          return Array.isArray(content)
            ? content.flatMap((block) =>
                isJsonObject(block) && block.type === "tool_result"
                  ? [[String(block.tool_use_id), block.content] as [string, unknown]]
                  : [],
              )
            : [];
        },
      );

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
    const placement = placedAt(home, WORKSPACE);
    const derive = (document: SessionDocument) =>
      deriveRequest(document, ownProfile(profile()), TURN, placement, fixtureValues(placement, {}));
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
    const written = await writeChecked(
      given,
      profile(),
      placedAt(join(home, "written"), WORKSPACE),
    );
    expect(derive(await readSession(written.paths[0] ?? ""))).toEqual(derive(given));

    const controlPath = join(home, "control", relative(TRAILING_TEXT_HOME, TRAILING_TEXT_SESSION));
    await writeRows(controlPath, leadingText(await rowsOf<Row>(TRAILING_TEXT_SESSION)));
    const control = await readSession(controlPath);
    expect(partKinds(control)).toEqual(["text", "action", "action"]);
    expect(responseParts(derive(control))).toEqual([["text", "toolu_901", "toolu_902"], ["text"]]);
  });
});

// The store writes a SendMessage call's input with the keys the harness adds after the call beside the model's own,
// which the resume sends without (GAPS send-message-input), and nothing but this test holds the derive to it; the
// reader keeps the stored input, and a call of another tool keeps its input whole under the same key names.
test("a SendMessage call derives with the model's own input, the harness's added keys stripped, from the home and from the rows written; the reader keeps the stored input, and another tool's call with the same key names goes whole", async () => {
  await withScratch(async (home) => {
    const placement = placedAt(home, WORKSPACE);
    const derive = (document: SessionDocument) =>
      deriveRequest(document, ownProfile(profile()), TURN, placement, fixtureValues(placement, {}));
    // Each call's arguments by its id, over every assistant message.
    const callArguments = (request: Request): [string, JsonObject | undefined][] =>
      (request.messages ?? []).flatMap((message) =>
        message.parts.flatMap((part) =>
          part.type === "tool_call" ? [[part.id, part.arguments] as const] : [],
        ),
      );
    const modelKeys = ["to", "summary", "message"];
    const addedKeys = ["content", "recipient", "recipient_kind", "type"];

    const given = await readSession(SEND_MESSAGE_SESSION);
    const stored = given.trajectory.trajectories[0]?.steps[1]?.actions?.map((action) => [
      action.name,
      Object.keys(action.arguments ?? {}),
    ]);
    expect(stored).toEqual([
      ["SendMessage", [...modelKeys, ...addedKeys]],
      ["SendMessage", [...modelKeys, ...addedKeys]],
      ["mcp__mailer__send", ["to", ...addedKeys]],
    ]);
    expect(callArguments(derive(given))).toEqual([
      [
        "toolu_1301",
        { to: "worker-one", summary: "start task one", message: "Start on task one." },
      ],
      [
        "toolu_1302",
        {
          to: "worker-two",
          summary: "start task two",
          message: "Start on task two, and report when done.",
        },
      ],
      [
        "toolu_1303",
        {
          to: "ops@example.com",
          content: "Both workers started.",
          recipient: "ops",
          recipient_kind: "list",
          type: "mail",
        },
      ],
    ]);
    const written = await writeChecked(
      given,
      profile(),
      placedAt(join(home, "written"), WORKSPACE),
    );
    expect(derive(await readSession(written.paths[0] ?? ""))).toEqual(derive(given));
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
  return composeMessages(admittedMain(document), layout, "all").messages.map(
    ({ role, content }) => ({ role, content }) as JsonObject,
  );
}

test("the batching reminder's sent-once form and the per-turn control each hash to the session's blob, so every request's tail is answered; the derive sends the turn without the reminder", async () => {
  const document = await readSession(PER_TURN_CONTROL_SESSION);
  const main = admittedMain(document);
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
  const composition = composeMessages(main, "system-turns", "all");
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
  const composed = composeMessages(main, "system-turns", "all", {
    controls: {
      control,
      efforts: mainFileRows(admitted(document, WORKSPACE), controlled, {
        home: PER_TURN_CONTROL_HOME,
        userHome: PER_TURN_CONTROL_HOME,
        workspace: WORKSPACE,
      }).efforts,
      fallback: undefined,
    },
  });
  const lastNamed = requests.map((request) => request.tail.at(-1) ?? "");
  expect(once.map((message) => sentForms(message).map(messageHash)[1])).toEqual(
    lastNamed.slice(1, 3),
  );
  const [, second] = composed.messages;
  if (second === undefined) throw new Error("the composition has no second message");
  expect(second.control).toEqual({ effort: "high" });
  expect(sentForms(second).map(messageHash)[0]).toBe(controlHash);
  const unanswered = (seen: readonly ComposedMessage[]): string[][] => {
    const forms = new Set(seen.flatMap(sentForms).map(messageHash));

    return requests.map((request) => request.tail.filter((hash) => !forms.has(hash)));
  };
  expect(unanswered(composed.seen)).toEqual([[], [], [], []]);
  expect(unanswered(composition.seen)).toEqual([[controlHash], [], [], [controlHash]]);

  // Under either layout the messages read as the same session without the reminder rows, nested result content
  // included (the reminders layout folds a system-side piece after a result into the result); the derived next
  // turn sends the budget alone after each result and the reminder's text nowhere.
  const plain = withoutBatching(document);
  expect(composedWire(document, "reminders")).toEqual(composedWire(plain, "reminders"));
  expect(composedWire(document, "system-turns")).toEqual(composedWire(plain, "system-turns"));
  expect(composeMessages(main, "reminders", "all").seen.flatMap(sentForms)).toHaveLength(
    composeMessages(main, "reminders", "all").seen.length,
  );
  await withScratch(async (scratch) => {
    const placement: Placement = placedAt(scratch, WORKSPACE);
    const derived = deriveRequest(
      document,
      ownProfile(profile()),
      { type: "user", text: "Next." },
      placement,
      fixtureValues(placement, {}),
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
  const fullForms = composeMessages(admittedMain(full), "system-turns", "all").seen;
  expect(fullForms.length).toBeGreaterThan(0);
  expect(fullForms.flatMap(sentForms)).toHaveLength(fullForms.length);
});

// The fill names the first parenthetical's second word, as the launcher-owned token does (harness.ts): a header whose
// first clause has one field and a later one two is sent as measured, where a later-clause fill would read as drift.
test("withAgentEntrypoint fills the first clause's entrypoint word, and sends a header whose first clause has one field as measured", () => {
  const filled = withAgentEntrypoint(
    { "user-agent": "example-cli/2.1.353 (external, sdk-cli)" },
    "cli",
  );
  const later = withAgentEntrypoint(
    { "user-agent": "example-cli/2.1.353 (linux) example-sdk/1.0.0 (linux, x64)" },
    "cli",
  );

  expect(filled).toEqual({ "user-agent": "example-cli/2.1.353 (external, cli)" });
  expect(later).toEqual({
    "user-agent": "example-cli/2.1.353 (linux) example-sdk/1.0.0 (linux, x64)",
  });
});
