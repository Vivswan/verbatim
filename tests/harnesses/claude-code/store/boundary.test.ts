// The store boundary, row by row: a session another Claude Code wrote reads and keeps that version; a row the store
// cannot hold is refused by name, the row's version beside the plug-in's. A boundary that let one through would
// surface as a wrong document far from its cause; one that refused by version alone turned away every session
// written before or after the pin.
//
// The cases: an unknown row kind; a row out of shape (a result's content, an attachment's fragments, a response's
// block index and flags, a result row's block order, a notice's subtype and text); a result for no call; a
// sidechain file that is not JSON; the line reader, which assembles a row from pieces and holds its memory to the
// rows, not the file.
//
// The chain the harness reads and the rows beside it are chain.test.ts; where a session is found under a home is
// session/locate.test.ts.

import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { verbatimExtension } from "../../../../src/atif/document/records.ts";
import { harness } from "../../../../src/harnesses/claude-code/harness/harness.ts";
import {
  COMPACT_BOUNDARY,
  NOTICE_SUBTYPES,
  STORE_VERSION,
  SUBAGENTS_DIR,
} from "../../../../src/harnesses/claude-code/harness/records.ts";
import { composeMessages } from "../../../../src/harnesses/claude-code/request/wire.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { recordOf } from "../../../../src/harnesses/claude-code/store/retained.ts";
import { readRows } from "../../../../src/harnesses/claude-code/store/rows.ts";
import { versionNotice } from "../../../../src/harnesses/contract/harness/harness.ts";
import { CHILD_CAP } from "../../../helpers/host/constants.ts";
import { metaPathOf, plantLines } from "../../../helpers/sessions/claude_code.ts";
import {
  profile,
  rowsOf,
  SESSION_MODEL,
  stepsOf,
  textBlock,
  WORKSPACE,
  withScratch,
  withSteps,
  writeUnder,
} from "../harness/fixtures.ts";
import { expectWrittenByteEqual } from "../harness/hand-built.ts";
import {
  callBlock,
  notice,
  OTHER_ID,
  response,
  responseMessage,
  resultBlock,
  row,
  UUIDS,
  uuid,
  withSession,
} from "../harness/lines.ts";
import { walkPaths } from "../harness/refusal-cases.ts";

setDefaultTimeout(CHILD_CAP);

// A version stamp is not a shape: the rows of another version are held to the one row shape, and the version they
// were written by rides on the trajectory and its mark, where `from` names it against the verified one and the
// writer's walk takes it back as the rows' own.
test("a session written by another version reads, carries that version, is named once, and walks clean", async () => {
  await withSession([row({ version: "2.1.300" })], async (path) => {
    const document = await readSession(path);
    const header = document.trajectory.trajectories[0]?.trajectory;

    expect(header?.agent.version).toBe("2.1.300");
    expect(
      header === undefined ? undefined : verbatimExtension("trajectory", header)?.harness,
    ).toEqual({
      name: "claude-code",
      version: "2.1.300",
    });
    expect(document.writtenBy).toEqual(["2.1.300"]);
    expect(versionNotice(harness, document.writtenBy)).toBe(
      `claude-code session written by 2.1.300; this plug-in is verified at ${STORE_VERSION}`,
    );
    expect(walkPaths(document)).toEqual([]);
  });
});

// A session resumed by another binary holds rows of both: the trajectory carries its first row's version, and the
// notice names the other where it falls outside the plug-in's line, as 2.1.301 falls below the floor.
test("a session resumed by a version below the floor carries its first row's version and names the other", async () => {
  const resumed = row({
    uuid: UUIDS[1],
    parentUuid: UUIDS[0],
    version: "2.1.301",
  });
  await withSession([row({}), resumed], async (path) => {
    const document = await readSession(path);

    expect(document.trajectory.trajectories[0]?.trajectory.agent.version).toBe(STORE_VERSION);
    expect(document.writtenBy).toEqual([STORE_VERSION, "2.1.301"]);
    expect(versionNotice(harness, document.writtenBy)).toBe(
      `claude-code session written by 2.1.301; this plug-in is verified at ${STORE_VERSION}`,
    );
  });
});

test("a row whose type is no string still names the version it says it was written by", async () => {
  await withSession([row({}), JSON.stringify({ type: 42, version: "2.1.300" })], async (path) => {
    await expect(readSession(path)).rejects.toMatchObject({
      name: "StoreError",
      where: { file: path, line: 2, version: "2.1.300" },
      refusal: { rule: "no-row" },
    });
  });
});

// The one read of the rendered message, as the CLI prints it: the words, then the version clause.
test("a row of another version out of shape refuses naming the field, that version, and the verified one", async () => {
  await withSession([row({ version: "2.1.300", message: "hello" })], async (path) => {
    await expect(readSession(path)).rejects.toThrow(
      new RegExp(
        `row type user lacks a valid message.*; written by ${RegExp.escape("2.1.300")}; this plug-in is verified at ${RegExp.escape(STORE_VERSION)}$`,
      ),
    );
  });
});

test("an unknown row kind is refused by name at its line", async () => {
  await withSession(
    [row({}), JSON.stringify({ type: "mystery", sessionId: OTHER_ID })],
    async (path) => {
      await expect(readSession(path)).rejects.toMatchObject({
        name: "StoreError",
        where: { file: path, line: 2 },
        refusal: { rule: "unknown-row", row: "mystery" },
      });
    },
  );
});

// The Messages API gives a result's content as text or blocks, or leaves it out; a reader that read any other
// shape as no output would drop the result from the retained row with nothing named, and a block that is no
// block would throw past the row.
test.each([
  [{ text: "kept" }, "message.content[0].content"],
  [[null], "message.content[0].content[0]"],
  [[{}], "message.content[0].content[0].type"],
])("a tool result whose content is %j is refused at its row", async (content, field) => {
  const result = resultRow([{ tool_use_id: "toolu_dup", type: "tool_result", content }]);
  const call = response({
    message: {
      ...responseMessage({ type: "tool_use", id: "toolu_dup", name: "Read", input: {} }),
      id: "msg_c1",
    },
    apiBlockIndex: 0,
  });
  await withSession([row({}), call, result], async (path) => {
    await expect(readSession(path)).rejects.toMatchObject({
      name: "StoreError",
      where: { line: 3 },
      refusal: { rule: "row-shape", row: "user", field },
    });
  });
});

// A result row answering a call no row made: in the session file, hung from the prompt; as a sidechain file's
// first row, hung from a row no file holds and stamped by another version, the shape a field session's in-process
// teammate transcripts took (GAPS `orphan-result`). The refusal names that file, its line, and the row's version.
function orphanResult(over: Record<string, unknown>): string {
  return row({
    uuid: UUIDS[1],
    parentUuid: UUIDS[0],
    message: {
      role: "user",
      content: [{ tool_use_id: "toolu_404", type: "tool_result", content: "x" }],
    },
    ...over,
  });
}

test.each([
  [
    "in the session file",
    [row({}), orphanResult({})],
    (path: string) => Promise.resolve({ file: path, line: 2, version: STORE_VERSION }),
  ],
  [
    "as a sidechain file's first row",
    [row({})],
    async (path: string) => {
      const file = join(dirname(path), OTHER_ID, SUBAGENTS_DIR, "agent-x.jsonl");
      const head = orphanResult({
        parentUuid: uuid(99),
        isSidechain: true,
        agentId: "x",
        sourceToolAssistantUUID: uuid(98),
        version: "2.1.300",
      });
      await plantLines(file, [`${head}\n`]);

      return { file, line: 1, version: "2.1.300" };
    },
  ],
])(
  "a tool result that answers no call %s is refused at its file, line, and version with the call id",
  async (_where, lines, plant) => {
    await withSession(lines, async (path) => {
      const where = await plant(path);
      await expect(readSession(path)).rejects.toMatchObject({
        name: "StoreError",
        where,
        refusal: { rule: "unknown-call", call: "toolu_404" },
      });
    });
  },
);

test("an attachment whose rendered field is not a fragment list is refused", async () => {
  const attachment = row({
    type: "attachment",
    uuid: UUIDS[1],
    parentUuid: UUIDS[0],
    attachment: { type: "date", date: "2026-03-04" },
    rendered: "Today's date is 2026-03-04.",
    renderedRole: "system",
  });
  await withSession([row({}), attachment], async (path) => {
    await expect(readSession(path)).rejects.toMatchObject({
      name: "StoreError",
      refusal: { rule: "row-shape", row: "attachment", field: "rendered" },
    });
  });
});

test("an attachment fragment with a key beside its content is refused", async () => {
  const attachment = row({
    type: "attachment",
    uuid: UUIDS[1],
    parentUuid: UUIDS[0],
    attachment: { type: "date", date: "2026-03-04" },
    rendered: [{ content: "Today's date is 2026-03-04.", extra: 1 }],
    renderedRole: "system",
  });
  await withSession([row({}), attachment], async (path) => {
    await expect(readSession(path)).rejects.toMatchObject({
      name: "StoreError",
      refusal: { rule: "row-shape", row: "attachment", field: "rendered[0].extra" },
    });
  });
});

// The harness sends its compaction summary as a message whose content is a plain string, and stores that message as
// a blob row; a reader that took blocks alone refused the whole session after the first compaction.
test("a blob row whose wire message is a plain string reads, and rides on the trajectory as it is", async () => {
  const blob = JSON.stringify({
    type: "api-request-blob",
    sessionId: OTHER_ID,
    hash: "0000000000000000000000000000000000000000000000000000000000000000",
    message: { role: "user", content: "Summary of the session so far." },
  });
  await withSession([row({}), blob], async (path) => {
    const main = (await readSession(path)).trajectory.trajectories[0];
    const record = verbatimExtension(
      "trajectory",
      main?.trajectory ?? { agent: { name: "" } },
    ) as unknown as { record: { after: { type: string; message?: { content: unknown } }[] } };

    expect(record.record.after.map((row) => [row.type, row.message?.content])).toEqual([
      ["api-request-blob", "Summary of the session so far."],
    ]);
  });
});

// A response row without a block index is the one block of its response; the harness's own response (the
// synthetic model) is no response at all (GAPS synthetic-row, read.test.ts), whatever index it carries.
test("a response row with no apiBlockIndex reads as one agent step, and one the harness made up as the harness's own step", async () => {
  const synthetic = response({
    uuid: UUIDS[2],
    parentUuid: UUIDS[1],
    message: {
      ...responseMessage(textBlock("No response requested.")),
      model: "<synthetic>",
      stop_reason: "stop_sequence",
    },
  });
  await withSession([row({}), response({}), synthetic], async (path) => {
    const [main] = (await readSession(path)).trajectory.trajectories;
    expect(main?.steps.map((step) => step.source)).toEqual(["user", "agent", "system"]);
    expect(main?.steps[1]).toMatchObject({
      model: { name: SESSION_MODEL },
      metrics: { response_id: "msg_s1" },
      content: [{ type: "text", text: "Nothing to do." }],
    });
    expect(main?.steps[2]?.content?.[0]).toMatchObject({
      type: "text",
      text: "No response requested.",
    });
    expect(main?.trajectory.agent.model).toEqual({ name: SESSION_MODEL });
  });
});

// The writer refuses a response left with no block (a response row holds at least one), so a reader that took
// such a row would give an agent step the store cannot hold; the schema holds the floor where the row is read.
test("an assistant row with no block is refused at its row", async () => {
  const empty = response({
    message: { ...responseMessage(textBlock("none")), content: [] },
  });
  await withSession([row({}), empty], async (path) => {
    await expect(readSession(path)).rejects.toMatchObject({
      name: "StoreError",
      where: { line: 2 },
      refusal: { rule: "row-shape", row: "assistant", field: "message.content" },
    });
  });
});

// The flag decides whether a row is the harness's own (GAPS synthetic-row), so a value that is no boolean is
// refused where the row is read, never read as the model's response by accident.
test("an assistant row whose isApiErrorMessage is no boolean is refused at its row", async () => {
  const flagged = response({ isApiErrorMessage: "true" });
  await withSession([row({}), flagged], async (path) => {
    await expect(readSession(path)).rejects.toMatchObject({
      name: "StoreError",
      where: { line: 2 },
      refusal: { rule: "row-shape", row: "assistant", field: "isApiErrorMessage" },
    });
  });
});

test("two rows of one response for the same block are refused with the response named", async () => {
  const second = response({
    uuid: UUIDS[2],
    parentUuid: UUIDS[1],
    apiBlockIndex: 0,
  });
  await withSession([row({}), response({ apiBlockIndex: 0 }), second], async (path) => {
    await expect(readSession(path)).rejects.toMatchObject({
      name: "StoreError",
      refusal: { rule: "block-twice", response: "msg_s1", block: 0 },
    });
  });
});

// The user row at UUIDS[2] under UUIDS[1] holding `content`: the result row after the call row of a three-row session.
function resultRow(content: Record<string, unknown>[]): string {
  return row({ uuid: UUIDS[2], parentUuid: UUIDS[1], message: { role: "user", content } });
}

// A result row's head run of results answers calls and the blocks after it are the turn after it (GAPS
// several-block-result-row), as the harness sends a message's results first; a result past that run would be lost
// in the turn, so the row is refused by its shape. The control is the same blocks with the results first.
test("a tool result row with a result after its other blocks is refused at that row; the same results ahead of the blocks read", async () => {
  const calls = response({
    message: {
      id: "msg_c2",
      type: "message",
      role: "assistant",
      model: SESSION_MODEL,
      content: [callBlock("toolu_a", "ls"), callBlock("toolu_b", "ls")],
      stop_reason: "tool_use",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
    apiBlockIndex: 0,
  });
  const text = textBlock("and then");
  await withSession(
    [row({}), calls, resultRow([resultBlock("toolu_a"), text, resultBlock("toolu_b")])],
    async (path) => {
      await expect(readSession(path)).rejects.toMatchObject({
        name: "StoreError",
        where: { line: 3 },
        refusal: { rule: "result-after-blocks" },
      });
    },
  );
  await withSession(
    [row({}), calls, resultRow([resultBlock("toolu_a"), resultBlock("toolu_b"), text])],
    async (path) => {
      const steps = stepsOf(await readSession(path));
      expect(steps.map((step) => step.source)).toEqual(["user", "agent", "user"]);
      expect(steps[1]?.actions?.map((action) => action.output)).toEqual([
        [{ type: "text", text: "toolu_a" }],
        [{ type: "text", text: "toolu_b" }],
      ]);
      expect(steps[2]?.content).toEqual([
        { type: "text", text: "and then", extensions: expect.anything() },
      ]);
    },
  );
});

// One result row is one record on one call of one response; a row answering two responses has no step to sit on,
// so the reader refuses it by name. The control is the same results in one response.
test("a tool result row answering two responses is refused at that row; the same results answering one response read", async () => {
  const responseRow = (uuid: string, parentUuid: string, messageId: string, calls: string[]) =>
    response({
      uuid,
      parentUuid,
      message: {
        id: messageId,
        type: "message",
        role: "assistant",
        model: SESSION_MODEL,
        content: calls.map((id) => callBlock(id)),
        stop_reason: "tool_use",
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
      apiBlockIndex: 0,
    });
  const results = (uuid: string, parentUuid: string, ids: string[]) =>
    row({
      uuid,
      parentUuid,
      message: {
        role: "user",
        content: ids.map((id) => resultBlock(id)),
      },
    });
  const first = responseRow(UUIDS[1], UUIDS[0], "msg_t1", ["toolu_a"]);
  const firstResult = results(UUIDS[2], UUIDS[1], ["toolu_a"]);
  const second = responseRow(UUIDS[3], UUIDS[2], "msg_t2", ["toolu_b"]);
  const spanning = results(UUIDS[4], UUIDS[3], ["toolu_b", "toolu_a"]);
  await withSession([row({}), first, firstResult, second, spanning], async (path) => {
    await expect(readSession(path)).rejects.toMatchObject({
      name: "StoreError",
      where: { line: 5 },
      refusal: { rule: "second-result-row", call: "toolu_a" },
    });
  });

  const both = responseRow(UUIDS[1], UUIDS[0], "msg_t1", ["toolu_a", "toolu_b"]);
  const twoResponses = responseRow(UUIDS[2], UUIDS[1], "msg_t2", ["toolu_c"]);
  const across = results(UUIDS[3], UUIDS[2], ["toolu_a", "toolu_c"]);
  await withSession([row({}), both, twoResponses, across], async (path) => {
    await expect(readSession(path)).rejects.toMatchObject({
      name: "StoreError",
      where: { line: 4 },
      refusal: { rule: "result-two-responses" },
    });
  });
  await withSession(
    [row({}), both, results(UUIDS[2], UUIDS[1], ["toolu_a", "toolu_b"])],
    async (path) => {
      const steps = stepsOf(await readSession(path));
      expect(steps[1]?.actions?.map((action) => action.output)).toEqual([
        [{ type: "text", text: "toolu_a" }],
        [{ type: "text", text: "toolu_b" }],
      ]);
    },
  );
});

test("a dangling symlink under subagents/ is passed over, not read", async () => {
  await withSession([row({})], async (path) => {
    const subagents = join(path.replace(".jsonl", ""), "subagents");
    mkdirSync(subagents, { recursive: true });
    symlinkSync(join(subagents, "missing-target"), join(subagents, "ghost"));
    expect((await readSession(path)).trajectory.trajectories).toHaveLength(1);
  });
});

test("a sidechain meta file that is not JSON is refused with its path", async () => {
  await withSession([row({})], async (path) => {
    const subagents = join(path.replace(".jsonl", ""), "subagents");
    await plantLines(join(subagents, "agent-x.jsonl"), [
      `${row({ isSidechain: true, agentId: "x" })}\n`,
    ]);
    writeFileSync(metaPathOf(join(subagents, "agent-x.jsonl")), "{not json");
    await expect(readSession(path)).rejects.toMatchObject({
      name: "StoreError",
      where: { file: metaPathOf(join(subagents, "agent-x.jsonl")), line: 1 },
      refusal: { rule: "not-json" },
    });
  });
});

// A read that fails and a parse that fails are two rules; one catch around both once reported an unreadable file
// as non-JSON.
test("a sidechain meta path that is a directory is refused as unreadable, not as non-JSON", async () => {
  await withSession([row({})], async (path) => {
    const subagents = join(path.replace(".jsonl", ""), "subagents");
    mkdirSync(metaPathOf(join(subagents, "agent-x.jsonl")), { recursive: true });
    await plantLines(join(subagents, "agent-x.jsonl"), [
      `${row({ isSidechain: true, agentId: "x" })}\n`,
    ]);
    await expect(readSession(path)).rejects.toMatchObject({
      name: "StoreError",
      where: { file: metaPathOf(join(subagents, "agent-x.jsonl")), line: 1 },
      refusal: { rule: "unreadable" },
    });
  });
});

const HOOK_SUMMARY = {
  hookCount: 1,
  hookInfos: [{ command: "echo done", durationMs: 3 }],
  hookErrors: [],
  failedHookErrorIndexes: [],
  hookAdditionalContext: [],
  preventedContinuation: false,
  stopReason: "",
  hasOutput: true,
  level: "suggestion",
};
const API_ERROR = {
  level: "error",
  error: {
    message: "529 Overloaded",
    status: 529,
    formatted: "529 Overloaded",
    connection: null,
    isNetworkDown: false,
    rateLimits: null,
    noResponse: null,
  },
  retryInMs: 1000,
  retryAttempt: 1,
  maxRetries: 10,
  source: "request_retry",
};
const LOCAL_COMMAND = {
  content: "<local-command-stdout>Session renamed to: example</local-command-stdout>",
  level: "info",
};
// The text blocks of composed messages, each message's in order, trailing white space cut.
function textsOf(messages: ReturnType<typeof composeMessages>["messages"]): string[][] {
  return messages.map((message) =>
    message.content.flatMap((block) =>
      block.type === "text" ? [String(block.text).trimEnd()] : [],
    ),
  );
}

// The harness writes these rows between the turns; a reader that stopped at them, or sent their
// text, would lose the session or change its request.
test("a notice row reads as a system step with its whole row retained, a text only where its subtype carries one, the next row linked through it, and writes back byte for byte", async () => {
  const [first, hook, second, failure, command] = UUIDS;
  const lines = [
    row({ uuid: first }),
    notice("stop_hook_summary", hook, first, { ...HOOK_SUMMARY, toolUseID: UUIDS[4] }),
    row({ uuid: second, parentUuid: hook, message: { role: "user", content: "again" } }),
    notice("api_error", failure, second, API_ERROR),
    notice("local_command", command, failure, {
      ...LOCAL_COMMAND,
      isMeta: false,
      commandRun: { command: "rename", args: "example", form: "note" },
    }),
  ];
  await withSession(lines, async (path) => {
    const document = await readSession(path);
    const steps = stepsOf(document);
    expect(steps.map((step) => [step.source, step.content, step.compaction])).toEqual([
      ["user", [{ type: "text", text: "hello" }], undefined],
      ["system", undefined, undefined],
      ["user", [{ type: "text", text: "again" }], undefined],
      ["system", undefined, undefined],
      [
        "system",
        [expect.objectContaining({ type: "text", text: LOCAL_COMMAND.content })],
        undefined,
      ],
    ]);
    // A local command's output reached the next request as the user's text (measured at 2.1.353), so the notice
    // composes as the user's text, merged with the adjacent user rows into one message that awaits no response;
    // the two notices without a text compose as nothing.
    const main = document.trajectory.trajectories[0];
    if (main === undefined) throw new Error("no main trajectory");

    const { messages, awaited } = composeMessages(main, document.blobs, "system-turns", "all");
    expect(textsOf(messages)).toEqual([["hello", "again", LOCAL_COMMAND.content]]);
    expect(awaited).toBe(false);
    const retained = steps.map((step) => recordOf(step)?.entries[0]?.row);
    expect(retained.map((kept) => [kept?.subtype, kept?.content])).toEqual([
      [undefined, undefined],
      ["stop_hook_summary", undefined],
      [undefined, undefined],
      ["api_error", undefined],
      ["local_command", LOCAL_COMMAND.content],
    ]);

    await withScratch(async (home) => {
      await expectWrittenByteEqual(document, path, home);
    });
  });
});

// Of the four notices that carry a text, the local command's alone reaches the next request as the user's text:
// an informational, an away-summary and a scheduled-task notice hand-authored with the same fields sent nothing
// (four fenced resumes at 2.1.358, GAPS `notice`); the reader still keeps each text as its step's part.
test("a texted notice other than a local command composes as nothing, its text kept on its step", async () => {
  const [first, note, second, away, fired, command] = UUIDS;
  const texted = (subtype: string, uuid: string, parent: string, content: string) =>
    notice(subtype, uuid, parent, { content, level: "info", isMeta: false });
  const lines = [
    row({ uuid: first }),
    texted("informational", note, first, "An informational notice."),
    row({ uuid: second, parentUuid: note, message: { role: "user", content: "again" } }),
    texted("away_summary", away, second, "While you were away: one task finished."),
    texted("scheduled_task_fire", fired, away, "Scheduled task example fired."),
    notice("local_command", command, fired, {
      ...LOCAL_COMMAND,
      isMeta: false,
      commandRun: { command: "rename", args: "example", form: "note" },
    }),
  ];
  await withSession(lines, async (path) => {
    const document = await readSession(path);
    const steps = stepsOf(document);
    expect(steps.map((step) => step.content?.[0])).toEqual([
      { type: "text", text: "hello" },
      expect.objectContaining({ type: "text", text: "An informational notice." }),
      { type: "text", text: "again" },
      expect.objectContaining({ type: "text", text: "While you were away: one task finished." }),
      expect.objectContaining({ type: "text", text: "Scheduled task example fired." }),
      expect.objectContaining({ type: "text", text: LOCAL_COMMAND.content }),
    ]);
    const main = document.trajectory.trajectories[0];
    if (main === undefined) throw new Error("no main trajectory");

    const { messages } = composeMessages(main, document.blobs, "system-turns", "all");
    expect(textsOf(messages)).toEqual([["hello", "again", LOCAL_COMMAND.content]]);
    await withScratch(async (home) => {
      await expectWrittenByteEqual(document, path, home);
    });
    // The text an edit gives an unsent notice's step writes into its row all the same, and the composer still sends
    // nothing for it: the sending rule is the wire's, not the writer's.
    const edited = withSteps(
      document,
      steps.map((step, at) =>
        at === 1 ? { ...step, content: [{ type: "text", text: "Edited note." }] } : step,
      ),
    );
    await withScratch(async (home) => {
      const written = await writeUnder(edited, profile(), {
        home,
        userHome: home,
        workspace: WORKSPACE,
        tree: WORKSPACE,
      });
      const rows = await rowsOf<{ subtype?: string; content?: string }>(written.paths[0] ?? "");
      expect(rows.find((row) => row.subtype === "informational")?.content).toBe("Edited note.");
    });
    const editedMain = edited.trajectory.trajectories[0];
    if (editedMain === undefined) throw new Error("no main trajectory");
    const recomposed = composeMessages(editedMain, edited.blobs, "system-turns", "all").messages;
    expect(textsOf(recomposed)).toEqual([["hello", "again", LOCAL_COMMAND.content]]);
  });
});

// The schema's subtype list and the roster records.ts declares are two declarations of one set; the refusal
// spells the schema's, so the message pins them to each other.
test("a system row of a subtype the store has not is refused naming every subtype, the roster's own", async () => {
  await withSession([row({}), notice("mystery", UUIDS[1], UUIDS[0], {})], async (path) => {
    let refusal = "";
    try {
      await readSession(path);
    } catch (error) {
      refusal = (error as Error).message;
    }
    const listed = /:2: row type system lacks a valid subtype: must be one of (\[.*\])/.exec(
      refusal,
    );
    expect(JSON.parse(listed?.[1] ?? "null")).toEqual([COMPACT_BOUNDARY, ...NOTICE_SUBTYPES]);
  });
});

test("a notice of a subtype that carries a text is refused without it", async () => {
  const bare = notice("local_command", UUIDS[1], UUIDS[0], { level: "info", isMeta: false });
  await withSession([row({}), bare], async (path) => {
    await expect(readSession(path)).rejects.toMatchObject({
      name: "StoreError",
      where: { line: 2 },
      refusal: { rule: "row-shape", row: "system", field: "content" },
    });
  });
});

// The three subtypes the probe and the census drew without a text (GAPS `notice`): a row of one with a text would
// read as a texted notice, so the schema holds the distinction it states.
test.each([
  ["stop_hook_summary", { ...HOOK_SUMMARY, toolUseID: UUIDS[4] }],
  ["api_error", API_ERROR],
  ["turn_duration", { durationMs: 1200, messageCount: 2, isMeta: true }],
])("a %s notice, whose subtype carries no text, is refused with one", async (subtype, own) => {
  const texted = notice(subtype, UUIDS[1], UUIDS[0], { ...own, content: "example text" });
  await withSession([row({}), texted], async (path) => {
    await expect(readSession(path)).rejects.toMatchObject({
      name: "StoreError",
      where: { line: 2 },
      refusal: { rule: "row-shape", row: "system", field: "content" },
    });
  });
});

// A session file can outgrow one string, so the reader takes the file in pieces: with a piece smaller than any
// line, every line is still assembled whole, a multi-byte character split across two pieces included.
test("the rows read in small pieces are the rows read whole, a line longer than a piece and a split character included", async () => {
  const accented = row({ message: { role: "user", content: "Z\u00fcrich \u00e0 la carte" } });
  const lines = [
    accented,
    row({ uuid: UUIDS[1], parentUuid: UUIDS[0], message: { role: "user", content: "again" } }),
  ];
  await withSession(lines, async (path) => {
    const whole = await Array.fromAsync(readRows(path));
    const pieces = await Array.fromAsync(readRows(path, 7));
    expect(whole.length).toBe(2);
    expect(pieces).toEqual(whole);
    expect(pieces.map((line) => line.line)).toEqual([1, 2]);
  });
});

// JSON leaves U+2028 and U+2029 unescaped inside a string, and node's readline takes both for line endings: the
// reader through it gave two broken rows for one. The control is the same row with the two characters escaped.
test("a row whose text holds a Unicode line separator reads as one step with the character kept, as the escaped spelling does", async () => {
  const text = "one\u2028two\u2029three";
  const separated = row({ message: { role: "user", content: text } });
  const escaped = separated.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
  const contentOf = (line: string) =>
    withSession([line], async (path) =>
      stepsOf(await readSession(path)).map((step) => step.content),
    );

  expect(await contentOf(escaped)).toEqual([[{ type: "text", text }]]);
  expect(await contentOf(separated)).toEqual([[{ type: "text", text }]]);
});

// The reader walks a file line by line, so its memory follows the rows, not the file: over a 50 MB file of rows
// padded with whitespace outside their strings (which the parse drops), the retained JavaScript heap, read after a
// forced full collection, grows by under HEAP_MARGIN at the read's midpoint and at its end, where a reader that
// joins the file (the control) grows it by the file at least. The retained heap is what the read holds; the
// process's resident size follows the allocator. Each read runs in its own process with the reader's module
// imported before the baseline, so the reading is the read's alone. The shipped runtime on a file past its string
// limit is tests/scripts/build/large-session.test.ts.
const PADDED_LINES = 500;
const PADDED_LINE_BYTES = 100 * 1024;
const HEAP_MARGIN = 16 * 1024 * 1024;
const ROWS_MODULE = resolve(import.meta.dir, "../../../../src/harnesses/claude-code/store/rows.ts");
const HEAP_PROBE = `
  const [, file, mode] = process.argv;
  const { readRows } = await import(${JSON.stringify(ROWS_MODULE)});
  const heapUsed = () => {
    Bun.gc(true);
    return process.memoryUsage().heapUsed;
  };
  const before = heapUsed();
  let rows = 0;
  let mid = 0;
  const counted = () => {
    rows += 1;
    if (rows === ${PADDED_LINES / 2}) mid = heapUsed() - before;
  };
  let held;
  if (mode === "whole") {
    held = require("node:fs").readFileSync(file, "utf8");
    for (const line of held.split("\\n")) {
      if (line.length === 0) continue;
      JSON.parse(line);
      counted();
    }
  } else {
    held = [];
    for await (const row of readRows(file)) {
      held.push(row);
      counted();
    }
  }
  const end = heapUsed() - before;
  process.stdout.write(JSON.stringify({ rows, mid, end, held: held.length }));
`;

/** One read of `file` in a fresh process: its retained heap growth at the midpoint and at the end, the rows it counted, and the length of what it held to the end (the file's text, or the rows). */
interface HeapGrowth {
  readonly rows: number;
  readonly mid: number;
  readonly end: number;
  readonly held: number;
}

function heapGrowth(file: string, mode: "rows" | "whole"): HeapGrowth {
  const child = Bun.spawnSync([process.execPath, "-e", HEAP_PROBE, file, mode], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (child.exitCode !== 0) throw new Error(child.stderr.toString());

  return JSON.parse(child.stdout.toString()) as HeapGrowth;
}

test("the reader's memory follows the rows, not the file: over a 50 MB file the retained heap grows by under the margin, where a joining read grows it by the file", async () => {
  await withScratch(async (home) => {
    const path = join(home, `${OTHER_ID}.jsonl`);
    const head = `{"type":"mode","sessionId":"${OTHER_ID}"`;
    const line = `${head}${" ".repeat(PADDED_LINE_BYTES - head.length - 2)}}\n`;
    writeFileSync(path, line.repeat(PADDED_LINES));
    const { size } = statSync(path);
    expect(size).toBe(PADDED_LINES * PADDED_LINE_BYTES);

    const whole = heapGrowth(path, "whole");
    expect([whole.rows, whole.held]).toEqual([PADDED_LINES, size]);
    expect(whole.mid).toBeGreaterThanOrEqual(size);
    expect(whole.end).toBeGreaterThanOrEqual(size);
    const streamed = heapGrowth(path, "rows");
    expect([streamed.rows, streamed.held]).toEqual([PADDED_LINES, PADDED_LINES]);
    expect(streamed.mid).toBeLessThan(HEAP_MARGIN);
    expect(streamed.end).toBeLessThan(HEAP_MARGIN);
  });
});
