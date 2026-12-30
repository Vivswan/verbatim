// The store boundary: a session another Claude Code wrote reads and keeps that version, while an unknown row kind,
// a row out of shape, a result for no call, and a bad rendered list are each refused by name with the row's version
// beside the plug-in's, and the one session in a home is found with or without its id. A boundary that let one of
// these through would surface as a wrong document far from its cause; one that refused by version alone turned
// away every real session written before or after the pin.
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { omit } from "es-toolkit";
import type { ContentPart, Step } from "../../../../src/atif/document/records.ts";
import { verbatimExtension } from "../../../../src/atif/document/records.ts";
import { harness } from "../../../../src/harnesses/claude-code/harness/harness.ts";
import {
  COMPACT_BOUNDARY,
  NOTICE_SUBTYPES,
  STORE_VERSION,
  type StoreRow,
} from "../../../../src/harnesses/claude-code/harness/records.ts";
import { composeMessages } from "../../../../src/harnesses/claude-code/request/wire.ts";
import {
  files,
  locate,
  projectSlug,
} from "../../../../src/harnesses/claude-code/session/locate.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { unsupportedFields } from "../../../../src/harnesses/claude-code/session/unsupported.ts";
import { recordOf } from "../../../../src/harnesses/claude-code/store/retained.ts";
import { readRows } from "../../../../src/harnesses/claude-code/store/rows.ts";
import { versionNotice } from "../../../../src/harnesses/contract/records.ts";
import {
  FULL_HOME,
  FULL_SESSION,
  profile,
  rowsOf,
  SESSION_ID,
  WORKSPACE,
  withScratch,
  writeChecked,
} from "../harness/fixtures.ts";
import { withStep, withTrajectory } from "../harness/refusal-cases.ts";

const OTHER_ID = "33333333-3333-4333-8333-333333333333";

// The uuid of a hand-built session's chain row `n`, counted from one.
function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

// The chain rows of a hand-built session, by position; built after its helper, so it sits below it.
const UUIDS = [uuid(1), uuid(2), uuid(3), uuid(4), uuid(5), uuid(6), uuid(7), uuid(8)] as const;

function row(over: Record<string, unknown>): string {
  return JSON.stringify({
    parentUuid: null,
    isSidechain: false,
    type: "user",
    message: { role: "user", content: "hello" },
    uuid: "00000000-0000-4000-8000-000000000001",
    timestamp: "2026-03-04T09:00:00.000Z",
    userType: "external",
    entrypoint: "cli",
    cwd: "/home/example/project",
    sessionId: OTHER_ID,
    version: STORE_VERSION,
    gitBranch: "main",
    ...over,
  });
}

async function withSession<T>(
  lines: readonly string[],
  body: (path: string) => T | Promise<T>,
): Promise<T> {
  return await withScratch(async (home) => {
    const dir = join(home, "projects", projectSlug("/home/example/project"));
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${OTHER_ID}.jsonl`);
    writeFileSync(path, `${lines.join("\n")}\n`);

    return await body(path);
  });
}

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
    expect(versionNotice(harness, document)).toBe(
      `claude-code session written by 2.1.300; this plug-in is verified at ${STORE_VERSION}`,
    );
    expect(unsupportedFields(document.trajectory, WORKSPACE, document.blobs)).toEqual([]);
  });
});

// A session resumed by another binary holds rows of both: the trajectory carries its first row's version, and
// the line names every other version the rows carry, so a later row's version is never silent.
test("a session resumed by another version carries its first row's version and is named by the other", async () => {
  const resumed = row({
    uuid: "00000000-0000-4000-8000-000000000002",
    parentUuid: "00000000-0000-4000-8000-000000000001",
    version: "2.1.301",
  });
  await withSession([row({}), resumed], async (path) => {
    const document = await readSession(path);

    expect(document.trajectory.trajectories[0]?.trajectory.agent.version).toBe(STORE_VERSION);
    expect(document.writtenBy).toEqual([STORE_VERSION, "2.1.301"]);
    expect(versionNotice(harness, document)).toBe(
      `claude-code session written by 2.1.301; this plug-in is verified at ${STORE_VERSION}`,
    );
  });
});

test("a row whose type is no string still names the version it says it was written by", async () => {
  await withSession([row({}), JSON.stringify({ type: 42, version: "2.1.300" })], async (path) => {
    await expect(readSession(path)).rejects.toThrow(
      new RegExp(
        `a line is not an object with a string type; written by ${RegExp.escape("2.1.300")}; this plug-in is verified at ${RegExp.escape(STORE_VERSION)}$`,
      ),
    );
  });
});

test("a row of another version out of shape refuses naming the field, that version, and the verified one", async () => {
  await withSession([row({ version: "2.1.300", message: "hello" })], async (path) => {
    await expect(readSession(path)).rejects.toThrow(
      new RegExp(
        `row type user lacks a valid message.*; written by ${RegExp.escape("2.1.300")}; this plug-in is verified at ${RegExp.escape(STORE_VERSION)}$`,
      ),
    );
  });
});

test("an unknown row kind is refused by name, the verified version beside it", async () => {
  await withSession(
    [row({}), JSON.stringify({ type: "mystery", sessionId: OTHER_ID })],
    async (path) => {
      await expect(readSession(path)).rejects.toThrow(
        new RegExp(
          `unknown row type mystery; this plug-in is verified at ${RegExp.escape(STORE_VERSION)}$`,
        ),
      );
    },
  );
});

// The Messages API gives a result's content as text or blocks, or leaves it out; a reader that read any other
// shape as no output would drop the result from the retained row with nothing named, and a block that is no
// block would throw past the row.
test.each([
  [{ text: "kept" }, "message.content[0].content: must be string"],
  [[null], "message.content[0].content[0]: must be object"],
  [[{}], "message.content[0].content[0].type: a required property"],
])("a tool result whose content is %j is refused at its row", async (content, fault) => {
  const result = row({
    uuid: "00000000-0000-4000-8000-000000000003",
    parentUuid: "00000000-0000-4000-8000-000000000002",
    message: {
      role: "user",
      content: [{ tool_use_id: "toolu_dup", type: "tool_result", content }],
    },
  });
  const call = response({
    message: {
      id: "msg_c1",
      type: "message",
      role: "assistant",
      model: "example-model",
      content: [{ type: "tool_use", id: "toolu_dup", name: "Read", input: {} }],
      stop_reason: "tool_use",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
    apiBlockIndex: 0,
  });
  await withSession([row({}), call, result], async (path) => {
    await expect(readSession(path)).rejects.toThrow(`:3: row type user lacks a valid ${fault}`);
  });
});

test("a tool result that answers no call is refused with the call id", async () => {
  const result = row({
    uuid: "00000000-0000-4000-8000-000000000002",
    parentUuid: "00000000-0000-4000-8000-000000000001",
    message: {
      role: "user",
      content: [{ tool_use_id: "toolu_404", type: "tool_result", content: "x" }],
    },
  });
  await withSession([row({}), result], async (path) => {
    await expect(readSession(path)).rejects.toThrow(/unknown call toolu_404/);
  });
});

test("an attachment whose rendered field is not a fragment list is refused", async () => {
  const attachment = row({
    type: "attachment",
    uuid: "00000000-0000-4000-8000-000000000002",
    parentUuid: "00000000-0000-4000-8000-000000000001",
    attachment: { type: "date", date: "2026-03-04" },
    rendered: "Today's date is 2026-03-04.",
    renderedRole: "system",
  });
  await withSession([row({}), attachment], async (path) => {
    await expect(readSession(path)).rejects.toThrow(/row type attachment lacks a valid rendered/);
  });
});

test("an attachment fragment with a key beside its content is refused", async () => {
  const attachment = row({
    type: "attachment",
    uuid: "00000000-0000-4000-8000-000000000002",
    parentUuid: "00000000-0000-4000-8000-000000000001",
    attachment: { type: "date", date: "2026-03-04" },
    rendered: [{ content: "Today's date is 2026-03-04.", extra: 1 }],
    renderedRole: "system",
  });
  await withSession([row({}), attachment], async (path) => {
    await expect(readSession(path)).rejects.toThrow(
      /row type attachment lacks a valid rendered\[0\]\.extra: not a field of the record/,
    );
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

test("the one session in a home is located with or without its id; an id not written yet is none; two need the id; none is an error", async () => {
  expect(locate(FULL_HOME)).toBe(FULL_SESSION);
  expect(locate(FULL_HOME, SESSION_ID)).toBe(FULL_SESSION);
  expect(locate(FULL_HOME, OTHER_ID)).toBeUndefined();
  await withSession([row({})], (path) => {
    const home = join(path, "..", "..", "..");
    mkdirSync(join(home, "projects", "-other-work"), { recursive: true });
    writeFileSync(
      join(home, "projects", "-other-work", `${SESSION_ID}.jsonl`),
      `${row({ sessionId: SESSION_ID })}\n`,
    );
    expect(() => locate(home)).toThrow(/2 sessions.*--id/);
    expect(locate(home, SESSION_ID)).toEndWith(`-other-work/${SESSION_ID}.jsonl`);
  });
  await withScratch((empty) => {
    expect(() => locate(empty)).toThrow(/no session under/);
  });
});

test("two workspaces alike in their first 200 converted characters get the same cut and a suffix of their own", () => {
  const one = `/home/example/${"w".repeat(230)}`;
  const other = `/home/example/${"w".repeat(229)}x`;
  const [first, second] = [projectSlug(one), projectSlug(other)];
  expect(first.slice(0, 201)).toBe(`${one.replace(/[^A-Za-z0-9]/g, "-").slice(0, 200)}-`);
  expect(second.slice(0, 201)).toBe(first.slice(0, 201));
  expect(second).not.toBe(first);
  expect(projectSlug("/home/example/project")).toBe("-home-example-project");
});

// The probe runner and `from` ask for a session by id before the harness has written it; a path that does not exist
// stood in for none and left the two readings apart.
test("a session asked for before the harness wrote it is none, and so are its files", async () => {
  await withScratch((home) => {
    expect(locate(home, OTHER_ID)).toBeUndefined();
    expect(files(home, OTHER_ID)).toEqual([]);
  });
});

function response(over: Record<string, unknown>): string {
  return row({
    type: "assistant",
    uuid: "00000000-0000-4000-8000-000000000002",
    parentUuid: "00000000-0000-4000-8000-000000000001",
    message: {
      id: "msg_s1",
      type: "message",
      role: "assistant",
      model: "example-model",
      content: [{ type: "text", text: "Nothing to do." }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
    ...over,
  });
}

// A response row without a block index is the one block of its response; the harness's own response (the
// synthetic model) is no response at all (GAPS synthetic-row, read.test.ts), whatever index it carries.
test("a response row with no apiBlockIndex reads as one agent step, and one the harness made up as the harness's own step", async () => {
  const synthetic = response({
    uuid: "00000000-0000-4000-8000-000000000003",
    parentUuid: "00000000-0000-4000-8000-000000000002",
    message: {
      ...responseMessage({ type: "text", text: "No response requested." }),
      model: "<synthetic>",
      stop_reason: "stop_sequence",
    },
  });
  await withSession([row({}), response({}), synthetic], async (path) => {
    const [main] = (await readSession(path)).trajectory.trajectories;
    expect(main?.steps.map((step) => step.source)).toEqual(["user", "agent", "system"]);
    expect(main?.steps[1]).toMatchObject({
      model: { name: "example-model" },
      metrics: { response_id: "msg_s1" },
      content: [{ type: "text", text: "Nothing to do." }],
    });
    expect(main?.steps[2]?.content?.[0]).toMatchObject({
      type: "text",
      text: "No response requested.",
    });
    expect(main?.trajectory.agent.model).toEqual({ name: "example-model" });
  });
});

// The writer refuses a response left with no block (a response row holds at least one), so a reader that took
// such a row would give an agent step the store cannot hold; the schema holds the floor where the row is read.
test("an assistant row with no block is refused at its row", async () => {
  const empty = response({
    message: { ...responseMessage({ type: "text", text: "none" }), content: [] },
  });
  await withSession([row({}), empty], async (path) => {
    await expect(readSession(path)).rejects.toThrow(
      /:2: row type assistant lacks a valid message\.content: must NOT have fewer than 1 items/,
    );
  });
});

// The flag decides whether a row is the harness's own (GAPS synthetic-row), so a value that is no boolean is
// refused where the row is read, never read as the model's response by accident.
test("an assistant row whose isApiErrorMessage is no boolean is refused at its row", async () => {
  const flagged = response({ isApiErrorMessage: "true" });
  await withSession([row({}), flagged], async (path) => {
    await expect(readSession(path)).rejects.toThrow(
      /:2: row type assistant lacks a valid isApiErrorMessage: must be boolean/,
    );
  });
});

test("two rows of one response for the same block are refused with the response named", async () => {
  const second = response({
    uuid: "00000000-0000-4000-8000-000000000003",
    parentUuid: "00000000-0000-4000-8000-000000000002",
    apiBlockIndex: 0,
  });
  await withSession([row({}), response({ apiBlockIndex: 0 }), second], async (path) => {
    await expect(readSession(path)).rejects.toThrow(/response msg_s1 has two rows for block 0/);
  });
});

// A real store written by 2.1.299 held two result rows answering one call under the call's row (GAPS
// second-result-row); the rows here are synthetic, in that shape. The control is the call answered by the second
// row alone.
test("two result rows answering one call under one row refuse at the second as a fork, two results in one row as a second result in that row; the one-row control reads on", async () => {
  const [prompt, call, denied, reply, asked, notice, rerun, after] = UUIDS;
  const written = { version: "2.1.299" };
  const rows = {
    prompt: row({
      uuid: prompt,
      message: { role: "user", content: "Remove the build folder." },
      ...written,
    }),
    call: response({
      uuid: call,
      parentUuid: prompt,
      message: responseMessage({
        type: "tool_use",
        id: "toolu_dup",
        name: "Bash",
        input: { command: "rm -r build" },
      }),
      apiBlockIndex: 0,
      ...written,
    }),
    denied: row({
      uuid: denied,
      parentUuid: call,
      timestamp: "2026-03-04T09:00:01.000Z",
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            content: "The user doesn't want to proceed with this tool use.",
            is_error: true,
            tool_use_id: "toolu_dup",
          },
        ],
      },
      toolUseResult: "The user doesn't want to proceed with this tool use.",
      toolDenialKind: "user",
      sourceToolAssistantUUID: call,
      ...written,
    }),
    reply: response({
      uuid: reply,
      parentUuid: denied,
      timestamp: "2026-03-04T09:00:02.000Z",
      message: {
        ...responseMessage({ type: "text", text: "Understood, the build folder stays." }),
        id: "msg_e2",
        stop_reason: "end_turn",
      },
      apiBlockIndex: 0,
      ...written,
    }),
    asked: row({
      uuid: asked,
      parentUuid: reply,
      timestamp: "2026-03-04T09:00:30.000Z",
      message: { role: "user", content: "Go ahead and remove it." },
      ...written,
    }),
    title: JSON.stringify({
      type: "custom-title",
      customTitle: "Build cleanup",
      sessionId: OTHER_ID,
    }),
    name: JSON.stringify({ type: "agent-name", agentName: "cleanup", sessionId: OTHER_ID }),
    notice: row({
      uuid: notice,
      parentUuid: asked,
      type: "system",
      subtype: "informational",
      level: "notice",
      content: "The tool will run with permission this time.",
      message: undefined,
      timestamp: "2026-03-04T09:00:31.000Z",
      ...written,
    }),
    rerun: row({
      uuid: rerun,
      parentUuid: call,
      timestamp: "2026-03-04T09:01:14.000Z",
      message: {
        role: "user",
        content: [{ tool_use_id: "toolu_dup", type: "tool_result", content: "removed build" }],
      },
      toolUseResult: { stdout: "removed build", stderr: "", interrupted: false },
      permissionDecision: { decision: "allow", source: "user", reasonType: "prompt" },
      sourceToolAssistantUUID: call,
      ...written,
    }),
    after: row({
      uuid: after,
      parentUuid: rerun,
      type: "attachment",
      attachment: { type: "date", date: "2026-03-04" },
      rendered: [{ content: "<system-reminder>\nToday's date is 2026-03-04.\n</system-reminder>" }],
      renderedRole: "system",
      message: undefined,
      timestamp: "2026-03-04T09:01:14.000Z",
      ...written,
    }),
  };
  const { title, name, ...chain } = rows;
  await withSession(
    [
      chain.prompt,
      chain.call,
      chain.denied,
      chain.reply,
      chain.asked,
      title,
      name,
      chain.notice,
      chain.rerun,
      chain.after,
    ],
    async (path) => {
      await expect(readSession(path)).rejects.toThrow(
        new RegExp(
          `:9: ${RegExp.escape(`the chain forks at row ${call}: two result rows answer call toolu_dup; verbatim reads one chain; written by 2.1.299; this plug-in is verified at ${STORE_VERSION}`)}$`,
        ),
      );
    },
  );

  const twice = row({
    uuid: rerun,
    parentUuid: call,
    message: {
      role: "user",
      content: [
        { tool_use_id: "toolu_dup", type: "tool_result", content: "removed build" },
        { tool_use_id: "toolu_dup", type: "tool_result", content: "removed build" },
      ],
    },
    sourceToolAssistantUUID: call,
    ...written,
  });
  await withSession([chain.prompt, chain.call, twice], async (path) => {
    await expect(readSession(path)).rejects.toThrow(
      /:3: a second result for call toolu_dup in one row; written by 2\.1\.299;/,
    );
  });

  await withSession([chain.prompt, chain.call, chain.rerun, chain.after], async (path) => {
    const document = await readSession(path);
    const steps = document.trajectory.trajectories[0]?.steps ?? [];
    expect(steps.map((step) => step.source)).toEqual(["user", "agent", "system"]);
    expect(
      steps[1]?.actions?.map((action) => [action.action_id, action.errored, action.output]),
    ).toEqual([["toolu_dup", undefined, [{ type: "text", text: "removed build" }]]]);
    expect(steps[1]?.end_time).toBe("2026-03-04T09:01:14.000Z");
    expect(document.writtenBy).toEqual(["2.1.299"]);
  });
});

// A result row's head run of results answers calls and the blocks after it are the turn after it (GAPS
// several-block-result-row), as the harness sends a message's results first; a result past that run would be lost
// in the turn, so the row is refused by its shape. The control is the same blocks with the results first.
test("a tool result row with a result after its other blocks is refused at that row; the same results ahead of the blocks read", async () => {
  const call = (id: string) => ({ type: "tool_use", id, name: "Bash", input: { command: "ls" } });
  const calls = response({
    message: {
      id: "msg_c2",
      type: "message",
      role: "assistant",
      model: "example-model",
      content: [call("toolu_a"), call("toolu_b")],
      stop_reason: "tool_use",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
    apiBlockIndex: 0,
  });
  const result = (id: string) => ({ tool_use_id: id, type: "tool_result", content: id });
  const text = { type: "text", text: "and then" };
  const results = (content: Record<string, unknown>[]) =>
    row({
      uuid: "00000000-0000-4000-8000-000000000003",
      parentUuid: "00000000-0000-4000-8000-000000000002",
      message: { role: "user", content },
    });
  await withSession(
    [row({}), calls, results([result("toolu_a"), text, result("toolu_b")])],
    async (path) => {
      await expect(readSession(path)).rejects.toThrow(
        /:3: a tool result row with a tool_result block after its other blocks/,
      );
    },
  );
  await withSession(
    [row({}), calls, results([result("toolu_a"), result("toolu_b"), text])],
    async (path) => {
      const steps = (await readSession(path)).trajectory.trajectories[0]?.steps ?? [];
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
  const call = (id: string) => ({ type: "tool_use", id, name: "Bash", input: { command: id } });
  const responseRow = (uuid: string, parentUuid: string, messageId: string, calls: string[]) =>
    response({
      uuid,
      parentUuid,
      message: {
        id: messageId,
        type: "message",
        role: "assistant",
        model: "example-model",
        content: calls.map(call),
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
        content: ids.map((id) => ({ tool_use_id: id, type: "tool_result", content: id })),
      },
    });
  const first = responseRow(
    "00000000-0000-4000-8000-000000000002",
    "00000000-0000-4000-8000-000000000001",
    "msg_t1",
    ["toolu_a"],
  );
  const firstResult = results(
    "00000000-0000-4000-8000-000000000003",
    "00000000-0000-4000-8000-000000000002",
    ["toolu_a"],
  );
  const second = responseRow(
    "00000000-0000-4000-8000-000000000004",
    "00000000-0000-4000-8000-000000000003",
    "msg_t2",
    ["toolu_b"],
  );
  const spanning = results(
    "00000000-0000-4000-8000-000000000005",
    "00000000-0000-4000-8000-000000000004",
    ["toolu_b", "toolu_a"],
  );
  await withSession([row({}), first, firstResult, second, spanning], async (path) => {
    await expect(readSession(path)).rejects.toThrow(
      /:5: two result rows answer call toolu_a; verbatim reads one chain;/,
    );
  });

  const both = responseRow(
    "00000000-0000-4000-8000-000000000002",
    "00000000-0000-4000-8000-000000000001",
    "msg_t1",
    ["toolu_a", "toolu_b"],
  );
  const twoResponses = responseRow(
    "00000000-0000-4000-8000-000000000003",
    "00000000-0000-4000-8000-000000000002",
    "msg_t2",
    ["toolu_c"],
  );
  const across = results(
    "00000000-0000-4000-8000-000000000004",
    "00000000-0000-4000-8000-000000000003",
    ["toolu_a", "toolu_c"],
  );
  await withSession([row({}), both, twoResponses, across], async (path) => {
    await expect(readSession(path)).rejects.toThrow(
      /:4: a tool result row answering two responses/,
    );
  });
  await withSession(
    [
      row({}),
      both,
      results("00000000-0000-4000-8000-000000000003", "00000000-0000-4000-8000-000000000002", [
        "toolu_a",
        "toolu_b",
      ]),
    ],
    async (path) => {
      const steps = (await readSession(path)).trajectory.trajectories[0]?.steps ?? [];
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
    mkdirSync(subagents, { recursive: true });
    writeFileSync(
      join(subagents, "agent-x.jsonl"),
      `${row({ isSidechain: true, agentId: "x" })}\n`,
    );
    writeFileSync(join(subagents, "agent-x.meta.json"), "{not json");
    await expect(readSession(path)).rejects.toThrow(/agent-x\.meta\.json:1: not JSON/);
  });
});

// The notice rows the fenced probe of 2.1.353 drew (a Stop hook, a 529 answered once, `/rename`), in its key order.
function notice(
  subtype: string,
  uuid: string,
  parentUuid: string | null,
  own: Record<string, unknown>,
  timestamp = "2026-03-04T09:00:01.000Z",
): string {
  return JSON.stringify({
    parentUuid,
    isSidechain: false,
    type: "system",
    subtype,
    ...own,
    timestamp,
    uuid,
    userType: "external",
    entrypoint: "cli",
    cwd: "/home/example/project",
    sessionId: OTHER_ID,
    version: STORE_VERSION,
    gitBranch: "main",
  });
}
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
// The reader of a real store meets these rows between the turns; a reader that stopped at them, or sent their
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
    const steps = document.trajectory.trajectories[0]?.steps ?? [];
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

    const { messages, awaited } = composeMessages(main, document.blobs, "system-turns");
    const texts = messages.map((message) =>
      message.content.flatMap((block) =>
        block.type === "text" ? [String(block.text).trimEnd()] : [],
      ),
    );
    expect(texts).toEqual([["hello", "again", LOCAL_COMMAND.content]]);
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
      const written = await writeChecked(document, profile(), { home, workspace: WORKSPACE });
      expect(readFileSync(written.paths[0] ?? "", "utf8")).toBe(readFileSync(path, "utf8"));
    });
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

// The header reads its prompt and tools off the last request shape in the file; a notice placed back among a
// response's rows takes its side rows with it, so the shape after the notice stays the last on write, or an
// unchanged session would refuse its own header.
// A request shape row whose one system text is `text`, which the header's instructions read back from.
function shape(text: string): string {
  return JSON.stringify({
    type: "api-request-shape",
    sessionId: OTHER_ID,
    shapeHash: text,
    shape: { system: [{ type: "text", text }], tools: [] },
  });
}

/** A text part an edit appends to a response. */
const APPENDED: ContentPart = { type: "text", text: "Appended." };

// The message of one example response's row holding `block`, in the store's key order.
function responseMessage(block: Record<string, unknown>): Record<string, unknown> {
  return {
    id: "msg_e1",
    type: "message",
    role: "assistant",
    model: "example-model",
    content: [block],
    stop_reason: "tool_use",
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  };
}

test("a request shape after a notice placed back among a response's rows stays the file's last on write", async () => {
  const [first, call, note, result] = UUIDS;
  const lines = [
    row({ uuid: first }),
    response({
      uuid: call,
      parentUuid: first,
      message: {
        id: "msg_n1",
        type: "message",
        role: "assistant",
        model: "example-model",
        content: [{ type: "tool_use", id: "toolu_n1", name: "Bash", input: { command: "true" } }],
        stop_reason: "tool_use",
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
      apiBlockIndex: 0,
    }),
    shape("First prompt."),
    notice("informational", note, call, { content: "A note.", level: "info", isMeta: false }),
    shape("Second prompt."),
    row({
      uuid: result,
      parentUuid: note,
      message: {
        role: "user",
        content: [{ tool_use_id: "toolu_n1", type: "tool_result", content: "ok" }],
      },
      sourceToolAssistantUUID: call,
    }),
  ];
  await withSession(lines, async (path) => {
    const document = await readSession(path);
    expect(document.trajectory.trajectories[0]?.trajectory.agent.system_instructions).toBe(
      "Second prompt.",
    );
    await withScratch(async (home) => {
      const written = await writeChecked(document, profile(), { home, workspace: WORKSPACE });
      expect(readFileSync(written.paths[0] ?? "", "utf8")).toBe(readFileSync(path, "utf8"));
    });
  });
});

// A response whose blocks changed (a text appended) is rendered, its recorded rows no longer standing for blocks;
// the side rows that stood before each row stay at its line all the same, and the writer and the header's read-back
// order (sideRowsOf) place the notice among them by one grouping (resultPlanOf), so the shapes keep their order and
// the instructions read back as the document says. A writer that gathered the rows' side rows into one run put
// the second shape before the first here, the instructions then reading back as the first.
test("an edited response keeps the request shapes around a notice in their order, the instructions reading back as given", async () => {
  const [first, text, note, call, result] = UUIDS;
  const lines = [
    row({ uuid: first }),
    response({
      uuid: text,
      parentUuid: first,
      message: responseMessage({ type: "text", text: "Looking." }),
      apiBlockIndex: 0,
    }),
    shape("First prompt."),
    notice("informational", note, text, { content: "A note.", level: "info", isMeta: false }),
    shape("Second prompt."),
    response({
      uuid: call,
      parentUuid: note,
      message: responseMessage({
        type: "tool_use",
        id: "toolu_e1",
        name: "Bash",
        input: { command: "true" },
      }),
      apiBlockIndex: 1,
    }),
    row({
      uuid: result,
      parentUuid: call,
      message: {
        role: "user",
        content: [{ tool_use_id: "toolu_e1", type: "tool_result", content: "ok" }],
      },
      sourceToolAssistantUUID: call,
    }),
  ];
  await withSession(lines, async (path) => {
    const document = await readSession(path);
    const instructions = (read: typeof document) =>
      read.trajectory.trajectories[0]?.trajectory.agent.system_instructions;
    expect(instructions(document)).toBe("Second prompt.");
    const edited = withStep(document, 1, (step) => ({
      ...step,
      content: [...(step.content ?? []), APPENDED],
    }));
    await withScratch(async (home) => {
      const control = await writeChecked(document, profile(), {
        home: join(home, "control"),
        workspace: WORKSPACE,
      });
      expect(readFileSync(control.paths[0] ?? "", "utf8")).toBe(readFileSync(path, "utf8"));
      const written = await writeChecked(edited, profile(), {
        home: join(home, "edited"),
        workspace: WORKSPACE,
      });
      const rows = await rowsOf<StoreRow>(written.paths[0] ?? "");
      expect(
        rows.map((kept) => (kept.type === "api-request-shape" ? kept.shapeHash : kept.type)),
      ).toEqual([
        "user",
        "assistant",
        "assistant",
        "assistant",
        "First prompt.",
        "system",
        "Second prompt.",
        "user",
      ]);
      expect(instructions(await readSession(written.paths[0] ?? ""))).toBe("Second prompt.");
    });
  });
});

// The chain row a placed notice takes its time from is the last one written before it, whatever groups sit
// between: a rendered response's later recorded rows keep their side rows at their lines as groups holding no
// row, and a writer reading the time off the group right before the notice found none there and fell back to
// the clock, the result's time one row later.
test("an untimed notice placed back after a rendered response takes the time of the chain row before it, not the result's", async () => {
  const [first, text, call, note, result] = UUIDS;
  const at = (second: number) => `2026-03-04T09:00:0${second}.000Z`;
  const lines = [
    row({ uuid: first, timestamp: at(0) }),
    response({
      uuid: text,
      parentUuid: first,
      message: responseMessage({ type: "text", text: "Looking." }),
      apiBlockIndex: 0,
      timestamp: at(1),
    }),
    response({
      uuid: call,
      parentUuid: text,
      message: responseMessage({
        type: "tool_use",
        id: "toolu_e1",
        name: "Bash",
        input: { command: "true" },
      }),
      apiBlockIndex: 1,
      timestamp: at(2),
    }),
    notice(
      "informational",
      note,
      call,
      { content: "A note.", level: "info", isMeta: false },
      at(3),
    ),
    row({
      uuid: result,
      parentUuid: note,
      message: {
        role: "user",
        content: [{ tool_use_id: "toolu_e1", type: "tool_result", content: "ok" }],
      },
      sourceToolAssistantUUID: call,
      timestamp: at(4),
    }),
  ];
  await withSession(lines, async (path) => {
    const untimed = withStep(await readSession(path), 2, (step) => omit(step, ["start_time"]));
    const edited = withStep(untimed, 1, (step) => ({
      ...step,
      content: [...(step.content ?? []), APPENDED],
    }));
    await withScratch(async (home) => {
      const times = async (document: typeof untimed, name: string) => {
        const written = await writeChecked(document, profile(), {
          home: join(home, name),
          workspace: WORKSPACE,
        });
        const rows = await rowsOf<StoreRow>(written.paths[0] ?? "");
        const index = rows.findIndex((kept) => kept.type === "system");

        return [rows[index - 1]?.timestamp, rows[index]?.timestamp, rows.at(-1)?.timestamp];
      };
      // The control: the response restored as recorded, the notice taking the call row's time.
      expect(await times(untimed, "control")).toEqual([at(2), at(2), at(4)]);
      const [before, own, last] = await times(edited, "edited");
      expect(own).toBe(before);
      expect(own).not.toBe(last);
    });
  });
});

// The real store's census showed the chain hanging past a turn_duration row at times (the next row's parent the
// notice's own parent); a writer that linked through it would rewrite an unchanged session's links.
test("a notice the next row's parent skips stays skipped on write", async () => {
  const [first, duration, second] = UUIDS;
  const lines = [
    row({ uuid: first }),
    notice("turn_duration", duration, first, { durationMs: 1200, messageCount: 2, isMeta: true }),
    row({ uuid: second, parentUuid: first, message: { role: "user", content: "again" } }),
  ];
  await withSession(lines, async (path) => {
    const document = await readSession(path);
    await withScratch(async (home) => {
      const written = await writeChecked(document, profile(), { home, workspace: WORKSPACE });
      expect(readFileSync(written.paths[0] ?? "", "utf8")).toBe(readFileSync(path, "utf8"));
    });
  });
});

// The reader folds a result into its response, so a notice the file held between the call and the result becomes
// the step after the response: the trajectory still ends at the result (the latest time, not the last step's), the
// writer puts the notice's row back at its line, or the rows and their links would move, and a step appended after
// takes the result's time, not the notice's.
test("a notice between a call and its result keeps its place and its links on write; the trajectory ends at the result and a step appended after takes its time", async () => {
  const [first, call, note, result] = UUIDS;
  const at = (second: number) => `2026-03-04T09:00:0${second}.000Z`;
  const lines = [
    row({ uuid: first }),
    response({
      uuid: call,
      parentUuid: first,
      timestamp: at(1),
      message: {
        id: "msg_n1",
        type: "message",
        role: "assistant",
        model: "example-model",
        content: [{ type: "tool_use", id: "toolu_n1", name: "Bash", input: { command: "true" } }],
        stop_reason: "tool_use",
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
      apiBlockIndex: 0,
    }),
    notice(
      "informational",
      note,
      call,
      { content: "A note.", level: "info", isMeta: false },
      at(2),
    ),
    row({
      uuid: result,
      parentUuid: note,
      timestamp: at(3),
      message: {
        role: "user",
        content: [{ tool_use_id: "toolu_n1", type: "tool_result", content: "ok" }],
      },
      sourceToolAssistantUUID: call,
    }),
  ];
  await withSession(lines, async (path) => {
    const document = await readSession(path);
    const main = document.trajectory.trajectories[0];
    expect(main?.steps.map((step) => step.source)).toEqual(["user", "agent", "system"]);
    expect(main?.trajectory.end_time).toBe(at(3));
    await withScratch(async (home) => {
      const written = await writeChecked(document, profile(), { home, workspace: WORKSPACE });
      expect(readFileSync(written.paths[0] ?? "", "utf8")).toBe(readFileSync(path, "utf8"));
    });

    const asked = { source: "user" as const, content: [{ type: "text" as const, text: "And?" }] };
    const appended = {
      ...document,
      trajectory: {
        ...document.trajectory,
        trajectories: document.trajectory.trajectories.map((trajectory) => ({
          ...trajectory,
          steps: [...trajectory.steps, asked],
        })),
      },
    };
    await withScratch(async (home) => {
      const written = await writeChecked(appended, profile(), { home, workspace: WORKSPACE });
      const rows = await rowsOf<StoreRow>(written.paths[0] ?? "");
      expect(rows.map((kept) => kept.timestamp)).toEqual([at(0), at(1), at(2), at(3), at(3)]);
    });
  });
});

test("a notice of a subtype that carries a text is refused without it", async () => {
  const bare = notice("local_command", UUIDS[1], UUIDS[0], { level: "info", isMeta: false });
  await withSession([row({}), bare], async (path) => {
    await expect(readSession(path)).rejects.toThrow(
      /:2: row type system lacks a valid content: a required property/,
    );
  });
});

// The three subtypes the probe and the census drew without a text (GAPS `notice`): a row of one with a text would
// read as a texted notice and send that text as the user's, so the schema holds the distinction it states.
test.each([
  ["stop_hook_summary", { ...HOOK_SUMMARY, toolUseID: UUIDS[4] }],
  ["api_error", API_ERROR],
  ["turn_duration", { durationMs: 1200, messageCount: 2, isMeta: true }],
])("a %s notice, whose subtype carries no text, is refused with one", async (subtype, own) => {
  const texted = notice(subtype, UUIDS[1], UUIDS[0], { ...own, content: "example text" });
  await withSession([row({}), texted], async (path) => {
    await expect(readSession(path)).rejects.toThrow(
      /:2: row type system lacks a valid content: not a field of the record here/,
    );
  });
});

// The session's own state rows as the full fixture authors them (four kinds the probe drew: custom-title with its
// agent-name, pr-link, worktree-state; the rest as the census shaped them), under this file's session id; a reader
// that refused any of them stops at the first.
const STATE_KINDS = [
  "custom-title",
  "agent-name",
  "ai-title",
  "permission-mode",
  "relocated",
  "worktree-state",
  "pr-link",
  "file-history-snapshot",
  "file-history-delta",
];
const STATE_ROWS: readonly StoreRow[] = (await rowsOf<StoreRow>(FULL_SESSION))
  .filter((kept) => STATE_KINDS.includes(kept.type))
  .map((kept) => JSON.parse(JSON.stringify(kept).replaceAll(SESSION_ID, OTHER_ID)) as StoreRow);
const UNSELECTED = STATE_KINDS.filter((kind) => !STATE_ROWS.some((kept) => kept.type === kind));
if (UNSELECTED.length > 0) throw new Error(`the fixture holds no ${UNSELECTED.join(", ")} row`);

test("the session's state rows ride before the chain row that follows them and write back byte for byte", async () => {
  const lines = [
    row({}),
    ...STATE_ROWS.map((state) => JSON.stringify(state)),
    row({ uuid: UUIDS[1], parentUuid: UUIDS[0], message: { role: "user", content: "again" } }),
  ];
  await withSession(lines, async (path) => {
    const document = await readSession(path);
    const second = document.trajectory.trajectories[0]?.steps[1];
    if (second === undefined) throw new Error("no second step");

    expect(recordOf(second)?.entries[0]?.before.map((kept) => kept.type)).toEqual(
      STATE_ROWS.map((state) => state.type),
    );

    await withScratch(async (home) => {
      const written = await writeChecked(document, profile(), { home, workspace: WORKSPACE });
      expect(readFileSync(written.paths[0] ?? "", "utf8")).toBe(readFileSync(path, "utf8"));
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
    const whole = await readRows(path);
    const pieces = await readRows(path, 7);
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
      (await readSession(path)).trajectory.trajectories[0]?.steps.map((step) => step.content),
    );

  expect(await contentOf(escaped)).toEqual([[{ type: "text", text }]]);
  expect(await contentOf(separated)).toEqual([[{ type: "text", text }]]);
});

// A notice the store's next row skipped stays skipped on write, but never as the file's first chain row: a prefix
// cut before it (a normal edit) leaves it the root, and the next row hangs from it, else the file would carry two
// roots; a session opening with a notice gets the same when a fresh step follows it. A writer that skipped either
// wrote a second root row the store's own link rule names.
test("a skipped notice left first by a prefix cut, or opening the file before a fresh step, is the row the next hangs from", async () => {
  const [first, duration, second] = UUIDS;
  // The notice at the first row's time, so the cut moves no trajectory start.
  const at = "2026-03-04T09:00:00.000Z";
  const cut = [
    row({ uuid: first }),
    notice(
      "turn_duration",
      duration,
      first,
      { durationMs: 1200, messageCount: 2, isMeta: true },
      at,
    ),
    row({ uuid: second, parentUuid: first, message: { role: "user", content: "again" } }),
  ];
  await withSession(cut, async (path) => {
    const document = await readSession(path);
    const trimmed = withTrajectory(document, 0, (trajectory) => ({
      ...trajectory,
      steps: trajectory.steps.slice(1),
    }));
    await withScratch(async (home) => {
      const written = await writeChecked(trimmed, profile(), { home, workspace: WORKSPACE });
      const rows = await rowsOf<StoreRow>(written.paths[0] ?? "");
      expect(rows.map((kept) => [kept.type, kept.parentUuid])).toEqual([
        ["system", null],
        ["user", duration],
      ]);
    });
  });
  const opening = [
    notice("informational", first, null, { content: "A note.", level: "info", isMeta: false }),
  ];
  await withSession(opening, async (path) => {
    const document = await readSession(path);
    const asked: Step = { source: "user", content: [{ type: "text", text: "hi" }] };
    const appended = withTrajectory(document, 0, (trajectory) => ({
      ...trajectory,
      steps: [...trajectory.steps, asked],
    }));
    await withScratch(async (home) => {
      const written = await writeChecked(appended, profile(), { home, workspace: WORKSPACE });
      const rows = await rowsOf<StoreRow>(written.paths[0] ?? "");
      expect(rows.map((kept) => [kept.type, kept.parentUuid])).toEqual([
        ["system", null],
        ["user", first],
      ]);
    });
  });
});

// The reader walks a file line by line, so its memory follows the rows, not the file: a 50 MB file of rows padded
// with whitespace outside their strings (which the parse drops) grows a fresh process by less than the file, where
// the whole-file read (the control) grows it by the file at least. Each read runs in its own process, so the
// measure is the read's and not this suite's heap. The shipped runtime on a file past its string limit is
// tests/scripts/build/large-session.test.ts.
const PADDED_LINES = 500;
const PADDED_LINE_BYTES = 100 * 1024;
const RSS_PROBE = `
  const [, file, mode] = process.argv;
  const before = process.memoryUsage().rss;
  const held = mode === "whole"
    ? require("node:fs").readFileSync(file, "utf8")
    : await (await import(${JSON.stringify(resolve(import.meta.dir, "../../../../src/harnesses/claude-code/store/rows.ts"))})).readRows(file);
  Bun.gc(true);
  const after = process.memoryUsage().rss;
  process.stdout.write(JSON.stringify({ rows: held.length, growth: after - before }));
`;

function rssGrowth(file: string, mode: "rows" | "whole"): { rows: number; growth: number } {
  const child = Bun.spawnSync([process.execPath, "-e", RSS_PROBE, file, mode], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (child.exitCode !== 0) throw new Error(child.stderr.toString());

  return JSON.parse(child.stdout.toString()) as { rows: number; growth: number };
}

test("the reader's memory follows the rows, not the file: a 50 MB file read line by line grows a process by less than the file", async () => {
  await withScratch(async (home) => {
    const path = join(home, `${OTHER_ID}.jsonl`);
    const head = `{"type":"mode","sessionId":"${OTHER_ID}"`;
    const line = `${head}${" ".repeat(PADDED_LINE_BYTES - head.length - 2)}}\n`;
    writeFileSync(path, line.repeat(PADDED_LINES));
    const { size } = statSync(path);
    expect(size).toBe(PADDED_LINES * PADDED_LINE_BYTES);

    const whole = rssGrowth(path, "whole");
    expect(whole.growth).toBeGreaterThanOrEqual(size);
    const streamed = rssGrowth(path, "rows");
    expect(streamed.rows).toBe(PADDED_LINES);
    expect(streamed.growth).toBeLessThan(size);
  });
});
