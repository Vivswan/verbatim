// The store boundary: a session another Claude Code wrote reads and keeps that version, while an unknown row kind,
// a row out of shape, a result for no call, and a bad rendered list are each refused by name with the row's version
// beside the plug-in's, and the one session in a home is found with or without its id. A boundary that let one of
// these through would surface as a wrong document far from its cause; one that refused by version alone turned
// away every real session written before or after the pin.
import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { setInUnsafe, updateInUnsafe } from "@thi.ng/paths";
import { projectPathToHash } from "cc-session-io";
import { Array as Arr } from "effect";
import { omit } from "es-toolkit";
import type { Action, ContentPart, Step } from "../../../../src/atif/document/records.ts";
import {
  VERBATIM_EXTENSION_NAMESPACE,
  verbatimExtension,
} from "../../../../src/atif/document/records.ts";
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
  sessionPath,
} from "../../../../src/harnesses/claude-code/session/locate.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import {
  callIdsOf,
  recordOf,
  recordOfAction,
  recordOfTrajectory,
  resultIdsOf,
} from "../../../../src/harnesses/claude-code/store/retained.ts";
import { readRows } from "../../../../src/harnesses/claude-code/store/rows.ts";
import {
  ACTION_ORDER,
  CARRIED_ANSWER,
  CARRIED_ANSWERS,
  NO_DESTINATION,
  TRAILING_DUPLICATE,
} from "../../../../src/harnesses/claude-code/walk/reasons.ts";
import { unsupportedFields } from "../../../../src/harnesses/claude-code/walk/walk.ts";
import { versionNotice } from "../../../../src/harnesses/contract/harness.ts";
import { withoutFields } from "../../../../src/harnesses/contract/paths.ts";
import type {
  Placement,
  SessionDocument,
  SessionFiles,
} from "../../../../src/harnesses/contract/records.ts";
import { refusalOf } from "../../../../src/harnesses/contract/walk.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { expectOnePass } from "../../../helpers/contract/one-pass.ts";
import { scaled } from "../../../helpers/host/constants.ts";
import {
  FORKED_SESSION,
  FULL_HOME,
  FULL_SESSION,
  profile,
  rowsOf,
  SESSION_ID,
  WORKSPACE,
  withScratch,
  writeChecked,
  writeUnder,
} from "../harness/fixtures.ts";
import { withAction, withStep, withTrajectory } from "../harness/refusal-cases.ts";

/** The placement a session is written under here: `home` as the harness home and the user home, WORKSPACE as the claimed workspace and the tree. */
function placed(home: string): Placement {
  return { home, userHome: home, workspace: WORKSPACE, tree: WORKSPACE };
}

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
    const dir = join(home, "projects", projectPathToHash("/home/example/project"));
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
    expect(versionNotice(harness, document.writtenBy)).toBe(
      `claude-code session written by 2.1.300; this plug-in is verified at ${STORE_VERSION}`,
    );
    expect(unsupportedFields(document.trajectory, WORKSPACE, document.blobs)).toEqual([]);
  });
});

// A session resumed by another binary holds rows of both: the trajectory carries its first row's version, and the
// notice names the other where it falls outside the plug-in's line, as 2.1.301 falls below the floor; a version
// inside the line takes its own rule and needs no word.
test("a session resumed by a version below the floor carries its first row's version and names the other", async () => {
  const resumed = row({
    uuid: "00000000-0000-4000-8000-000000000002",
    parentUuid: "00000000-0000-4000-8000-000000000001",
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
    await expect(readSession(path)).rejects.toMatchObject({
      name: "StoreError",
      where: { line: 3 },
      refusal: { rule: "row-shape", row: "user", field },
    });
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
    await expect(readSession(path)).rejects.toMatchObject({
      name: "StoreError",
      where: { line: 2 },
      refusal: { rule: "unknown-call", call: "toolu_404" },
    });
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
    await expect(readSession(path)).rejects.toMatchObject({
      name: "StoreError",
      refusal: { rule: "row-shape", row: "attachment", field: "rendered" },
    });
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

test("two workspaces alike in their first 200 converted characters get session folders with the same cut and a suffix of their own", () => {
  const home = "/home/example/.claude";
  const one = `/home/example/${"w".repeat(230)}`;
  const other = `/home/example/${"w".repeat(229)}x`;
  const folder = (workspace: string): string =>
    basename(dirname(sessionPath(home, workspace, SESSION_ID)));
  const [first, second] = [folder(one), folder(other)];
  expect(first.slice(0, 201)).toBe(`${one.replace(/[^A-Za-z0-9]/g, "-").slice(0, 200)}-`);
  expect(second.slice(0, 201)).toBe(first.slice(0, 201));
  expect(second).not.toBe(first);
  expect(sessionPath(home, "/home/example/project", SESSION_ID)).toBe(
    `${home}/projects/-home-example-project/${SESSION_ID}.jsonl`,
  );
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
    uuid: "00000000-0000-4000-8000-000000000003",
    parentUuid: "00000000-0000-4000-8000-000000000002",
    apiBlockIndex: 0,
  });
  await withSession([row({}), response({ apiBlockIndex: 0 }), second], async (path) => {
    await expect(readSession(path)).rejects.toMatchObject({
      name: "StoreError",
      refusal: { rule: "block-twice", response: "msg_s1", block: 0 },
    });
  });
});

// A real store written by 2.1.299 held two result rows answering one call under the call's row: a permission
// denial, then on that branch a response, a person's turn and a notice, then the call run again, the file
// continuing from the second row (GAPS forked-chain); the rows here are synthetic, in that shape. The harness
// resumes the file from its last row, so the second result and the rows after it are the chain; the denial and the
// branch under it, the side rows among them included, ride on the second result's record and write back in place.
// The control is the call answered by the second row alone; two results in one row still refuse at that row.
test("two result rows answering one call under one row read as the last row's chain, the first with its branch carried on the second's record and written back byte for byte; two results in one row refuse at that row", async () => {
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
  const lines = [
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
  ];
  await withSession(lines, async (path) => {
    const document = await readSession(path);
    const steps = document.trajectory.trajectories[0]?.steps ?? [];
    expect(steps.map((step) => step.source)).toEqual(["user", "agent", "system"]);
    const [action] = steps[1]?.actions ?? [];
    expect([action?.action_id, action?.errored, action?.output]).toEqual([
      "toolu_dup",
      undefined,
      [{ type: "text", text: "removed build" }],
    ]);
    expect(steps[1]?.end_time).toBe("2026-03-04T09:01:14.000Z");
    expect(
      (action === undefined ? undefined : recordOfAction(action))?.entries.map(
        ({ line, before }) => [line, before],
      ),
    ).toEqual([[9, lines.slice(2, 8).map((line) => JSON.parse(line))]]);
    expect(unsupportedFields(document.trajectory, WORKSPACE, document.blobs)).toEqual([]);
    expect(document.writtenBy).toEqual(["2.1.299"]);
    await withScratch(async (home) => {
      const files = await writeChecked(document, profile(), placed(home));
      expect(readFileSync(files.paths[0] ?? "", "utf8")).toBe(readFileSync(path, "utf8"));
    });
  });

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
    await expect(readSession(path)).rejects.toMatchObject({
      name: "StoreError",
      where: { line: 3, version: "2.1.299" },
      refusal: { rule: "second-result-in-row", call: "toolu_dup" },
    });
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

// The first text of each step, by which a chain's turns are told apart.
function firstTexts(document: SessionDocument): (string | undefined)[] {
  return (document.trajectory.trajectories[0]?.steps ?? []).map((step) => {
    const [part] = step.content ?? [];

    return part?.type === "text" ? part.text : undefined;
  });
}

// One response row of a text, `id` its message's, at its uuid and parent.
function textResponse(
  uuid: string,
  parentUuid: string,
  id: string,
  text: string,
  time: string,
): string {
  return response({
    uuid,
    parentUuid,
    timestamp: time,
    message: { ...responseMessage({ type: "text", text }), id, stop_reason: "end_turn" },
    apiBlockIndex: 0,
  });
}

// A last-prompt row naming `leafUuid`, as the harness writes one after a turn.
function lastPrompt(leafUuid: string, text: string): string {
  return JSON.stringify({ type: "last-prompt", lastPrompt: text, leafUuid, sessionId: OTHER_ID });
}

// A session forking below its first reply: the head (a prompt, a reply), then under the reply two turns of a
// prompt and a reply each, `fruit` and `animal`, the fruit turn carrying the later times.
const FORK_HEAD = [
  row({ uuid: UUIDS[0] }),
  textResponse(UUIDS[1], UUIDS[0], "msg_h1", "Blue.", "2026-03-04T09:00:01.000Z"),
];
const FRUIT = [
  row({
    uuid: UUIDS[2],
    parentUuid: UUIDS[1],
    timestamp: "2026-03-04T09:05:00.000Z",
    message: { role: "user", content: "Name a fruit." },
  }),
  textResponse(UUIDS[3], UUIDS[2], "msg_d1", "Pear.", "2026-03-04T09:05:01.000Z"),
];
const ANIMAL = [
  row({
    uuid: UUIDS[4],
    parentUuid: UUIDS[1],
    timestamp: "2026-03-04T09:02:00.000Z",
    message: { role: "user", content: "Name an animal." },
  }),
  textResponse(UUIDS[5], UUIDS[4], "msg_l1", "Otter.", "2026-03-04T09:02:01.000Z"),
];
const HEAD_TEXTS = ["hello", "Blue."];

// Measured in the fence at 2.1.353 (GAPS forked-chain): the harness resumes a forked file from its last chain
// row, whatever the rows' times; a `last-prompt` row naming a chain row moves the leaf to the last row among that
// row and its descendants, so a row of the other branch takes the branch, an ancestor of the last row moves
// nothing, and a row the file lacks moves nothing. The rows off that chain ride on the next chain row's record,
// or on the trajectory where none follows, and write back in place, so the file comes back byte for byte.
test.each([
  {
    name: "the branch written last, the one with the earlier times",
    lines: [...FORK_HEAD, ...FRUIT, ...ANIMAL],
    texts: [...HEAD_TEXTS, "Name an animal.", "Otter."],
    carriedOn: 2,
    carried: [2, 3],
    trailing: [],
  },
  {
    name: "the branch written last, the one with the later times",
    lines: [...FORK_HEAD, ...ANIMAL, ...FRUIT],
    texts: [...HEAD_TEXTS, "Name a fruit.", "Pear."],
    carriedOn: 2,
    carried: [2, 3],
    trailing: [],
  },
  {
    name: "the branch a last-prompt row names by its tip, the other riding on the trajectory",
    lines: [...FORK_HEAD, ...FRUIT, ...ANIMAL, lastPrompt(UUIDS[3], "Name a fruit.")],
    texts: [...HEAD_TEXTS, "Name a fruit.", "Pear."],
    carriedOn: undefined,
    carried: [],
    trailing: [4, 5, 6],
  },
  {
    name: "the branch written last, a last-prompt row naming an ancestor of its tip",
    lines: [...FORK_HEAD, ...FRUIT, ...ANIMAL, lastPrompt(UUIDS[1], "hello")],
    texts: [...HEAD_TEXTS, "Name an animal.", "Otter."],
    carriedOn: 2,
    carried: [2, 3],
    trailing: [6],
  },
  {
    name: "the branch written last, a last-prompt row naming no row of the file",
    lines: [...FORK_HEAD, ...FRUIT, ...ANIMAL, lastPrompt(UUIDS[7], "hello")],
    texts: [...HEAD_TEXTS, "Name an animal.", "Otter."],
    carriedOn: 2,
    carried: [2, 3],
    trailing: [6],
    // A reference to a row the file lacks is written naming the chain's last row, the row the harness falls back
    // to, so a later edit cannot move the selection (the writer's selector rule).
    writtenLast: lastPrompt(UUIDS[5], "hello"),
  },
])(
  "a session forking at a user row reads as $name, the rows off the chain carried and written back byte for byte",
  async ({ lines, texts, carriedOn, carried, trailing, writtenLast }) => {
    await withSession(lines, async (path) => {
      const document = await readSession(path);
      const main = document.trajectory.trajectories[0];
      const steps = main?.steps ?? [];
      expect(firstTexts(document)).toEqual([...texts]);
      const parsed = lines.map((line) => JSON.parse(line) as StoreRow);
      const before = steps.flatMap((step, index) =>
        (recordOf(step)?.entries[0]?.before ?? []).map((kept) => [index, kept] as const),
      );
      expect(before).toEqual(carried.map((at) => [carriedOn ?? -1, Arr.getUnsafe(parsed, at)]));
      expect(main === undefined ? undefined : recordOfTrajectory(main.trajectory)?.after).toEqual(
        trailing.map((at) => Arr.getUnsafe(parsed, at)),
      );
      expect(unsupportedFields(document.trajectory, WORKSPACE, document.blobs)).toEqual([]);
      await withScratch(async (home) => {
        const files = await writeChecked(document, profile(), placed(home));
        const expected = [...lines.slice(0, -1), writtenLast ?? lines.at(-1)].join("\n");
        expect(readFileSync(files.paths[0] ?? "", "utf8")).toBe(`${expected}\n`);
      });
    });
  },
);

// One call row of a parallel response, `index` its block, at its uuid and parent.
function callResponse(uuid: string, parentUuid: string, id: string, index: number): string {
  return response({
    uuid,
    parentUuid,
    timestamp: "2026-03-04T09:00:01.000Z",
    message: {
      ...responseMessage({ type: "tool_use", id, name: "Bash", input: { command: id } }),
      id: "msg_p1",
    },
    apiBlockIndex: index,
  });
}

// A result row answering `id` with `text`, hanging from the row `source`, which holds its call.
function resultRow(uuid: string, source: string, id: string, text: string, time: string): string {
  return row({
    uuid,
    parentUuid: source,
    timestamp: time,
    message: { role: "user", content: [{ tool_use_id: id, type: "tool_result", content: text }] },
    toolUseResult: { stdout: text, stderr: "", interrupted: false },
    sourceToolAssistantUUID: source,
  });
}

// The harness's own parallel-call rows at 2.1.353: a text row, one row per call, and the rows after the calls.
const PARALLEL_HEAD = [
  row({ uuid: UUIDS[0] }),
  response({
    uuid: UUIDS[1],
    parentUuid: UUIDS[0],
    timestamp: "2026-03-04T09:00:01.000Z",
    message: { ...responseMessage({ type: "text", text: "Running both." }), id: "msg_p1" },
    apiBlockIndex: 0,
  }),
  callResponse(UUIDS[2], UUIDS[1], "toolu_pa", 1),
  callResponse(UUIDS[3], UUIDS[2], "toolu_pb", 2),
];
const SECOND_RESULT = resultRow(UUIDS[6], UUIDS[3], "toolu_pb", "two", "2026-03-04T09:00:03.000Z");
const PARALLEL_DONE = textResponse(
  UUIDS[7],
  UUIDS[6],
  "msg_p2",
  "Both printed.",
  "2026-03-04T09:00:04.000Z",
);

// Measured on the harness's own file at 2.1.353 (GAPS forked-chain): each result row of a parallel call hangs from
// its own call's row, so the first result is off the last row's chain, and the harness pulls it in by its call;
// with two rows off the chain answering one call it pulls the first in the file, a row hanging below a pulled
// result stays off the chain, and a response's rows go whole, by message id, a text after the calls included.
// The writer links a result row from its call's row too (store-fields) and a row off the chain as read, so such a
// file comes back byte for byte.
test.each([
  {
    name: "each result row hanging from its own call's row",
    lines: [
      ...PARALLEL_HEAD,
      resultRow(UUIDS[4], UUIDS[2], "toolu_pa", "one", "2026-03-04T09:00:02.000Z"),
      SECOND_RESULT,
      PARALLEL_DONE,
    ],
    outputs: ["one", "two"],
    parts: ["text", "action", "action"],
    carried: [] as number[],
  },
  {
    name: "two result rows off the chain answering the first call, the first in the file pulled",
    lines: [
      ...PARALLEL_HEAD,
      resultRow(UUIDS[4], UUIDS[2], "toolu_pa", "first", "2026-03-04T09:00:02.500Z"),
      resultRow(UUIDS[5], UUIDS[2], "toolu_pa", "second", "2026-03-04T09:00:02.000Z"),
      SECOND_RESULT,
      PARALLEL_DONE,
    ],
    outputs: ["first", "two"],
    parts: ["text", "action", "action"],
    carried: [5],
  },
  {
    name: "a text row after the calls hanging from the second call's row, read with its response",
    lines: [
      row({ uuid: UUIDS[0] }),
      callResponse(UUIDS[1], UUIDS[0], "toolu_pa", 0),
      callResponse(UUIDS[2], UUIDS[1], "toolu_pb", 1),
      response({
        uuid: UUIDS[3],
        parentUuid: UUIDS[2],
        timestamp: "2026-03-04T09:00:01.000Z",
        message: { ...responseMessage({ type: "text", text: "Running both." }), id: "msg_p1" },
        apiBlockIndex: 2,
      }),
      resultRow(UUIDS[4], UUIDS[1], "toolu_pa", "one", "2026-03-04T09:00:02.000Z"),
      resultRow(UUIDS[6], UUIDS[2], "toolu_pb", "two", "2026-03-04T09:00:03.000Z"),
      PARALLEL_DONE,
    ],
    outputs: ["one", "two"],
    parts: ["action", "action", "text"],
    carried: [] as number[],
  },
  {
    name: "a row opening with a text before a result for the first call, no result row, left off the chain",
    lines: [
      ...PARALLEL_HEAD,
      row({
        uuid: UUIDS[4],
        parentUuid: UUIDS[2],
        timestamp: "2026-03-04T09:00:01.500Z",
        message: {
          role: "user",
          content: [
            { type: "text", text: "A note first." },
            { tool_use_id: "toolu_pa", type: "tool_result", content: "not a result row" },
          ],
        },
        sourceToolAssistantUUID: UUIDS[2],
      }),
      resultRow(UUIDS[5], UUIDS[2], "toolu_pa", "one", "2026-03-04T09:00:02.000Z"),
      SECOND_RESULT,
      PARALLEL_DONE,
    ],
    outputs: ["one", "two"],
    parts: ["text", "action", "action"],
    carried: [4],
    holder: "toolu_pa",
  },
  {
    name: "a reply hanging below the pulled result, which stays off the chain",
    lines: [
      ...PARALLEL_HEAD,
      resultRow(UUIDS[4], UUIDS[2], "toolu_pa", "one", "2026-03-04T09:00:02.000Z"),
      textResponse(UUIDS[5], UUIDS[4], "msg_x1", "A stray reply.", "2026-03-04T09:00:02.500Z"),
      SECOND_RESULT,
      PARALLEL_DONE,
    ],
    outputs: ["one", "two"],
    parts: ["text", "action", "action"],
    carried: [5],
  },
])(
  "a parallel call linked as the harness links it reads both results, $name, and writes back byte for byte",
  async ({ lines, outputs, parts, carried, holder = "toolu_pb" }) => {
    await withSession(lines, async (path) => {
      const document = await readSession(path);
      const steps = document.trajectory.trajectories[0]?.steps ?? [];
      expect(steps.map((step) => step.source)).toEqual(["user", "agent", "agent"]);
      expect(steps[1]?.content?.map((part) => part.type)).toEqual([...parts]);
      expect(steps[1]?.actions?.map((action) => action.output)).toEqual(
        outputs.map((text) => [{ type: "text", text }]),
      );
      const parsed = lines.map((line) => JSON.parse(line) as StoreRow);
      const second = steps[1]?.actions?.find((action) => action.action_id === holder);
      expect(
        (second === undefined ? undefined : recordOfAction(second))?.entries[0]?.before,
      ).toEqual(carried.map((at) => Arr.getUnsafe(parsed, at)));
      expect(unsupportedFields(document.trajectory, WORKSPACE, document.blobs)).toEqual([]);
      await withScratch(async (home) => {
        const files = await writeChecked(document, profile(), placed(home));
        expect(readFileSync(files.paths[0] ?? "", "utf8")).toBe(`${lines.join("\n")}\n`);
        const back = await readSession(files.paths[0] ?? "");
        expect(
          back.trajectory.trajectories[0]?.steps.map((step) =>
            step.actions?.map((action) => action.output),
          ),
        ).toEqual(steps.map((step) => step.actions?.map((action) => action.output)));
      });
    });
  },
);

// A `last-prompt` row naming the first result of a two-call response: the links decide what descends from that
// result and so where the leaf sits (GAPS forked-chain): in file order the reply descends and is a step; with the
// result hung from its own call's row the reply is off the chain. The writer keeps whichever the document holds
// (GAPS store-fields), so each file comes back byte for byte and rereads as read.
test.each([
  {
    name: "linked in file order, the reply a step",
    firstParent: UUIDS[3],
    secondParent: UUIDS[4],
    sources: ["user", "agent", "agent"],
  },
  {
    name: "the first result hung from its call's row, the reply off the chain",
    firstParent: UUIDS[2],
    secondParent: UUIDS[3],
    sources: ["user", "agent"],
  },
])(
  "a two-call response under a last-prompt row naming its first result, $name, writes back byte for byte and rereads as read",
  async ({ firstParent, secondParent, sources }) => {
    const linkedTo = (line: string, parentUuid: string): string =>
      JSON.stringify({ ...(JSON.parse(line) as StoreRow), parentUuid });
    const lines = [
      ...PARALLEL_HEAD,
      linkedTo(
        resultRow(UUIDS[4], UUIDS[2], "toolu_pa", "one", "2026-03-04T09:00:02.000Z"),
        firstParent,
      ),
      linkedTo(SECOND_RESULT, secondParent),
      PARALLEL_DONE,
      lastPrompt(UUIDS[4], "Print one and two."),
    ];
    const sourcesOf = (document: SessionDocument) =>
      document.trajectory.trajectories[0]?.steps.map((step) => step.source);
    await withSession(lines, async (path) => {
      const document = await readSession(path);
      expect(sourcesOf(document)).toEqual([...sources]);
      await withScratch(async (home) => {
        const written = await writeChecked(document, profile(), placed(home));
        expect(readFileSync(written.paths[0] ?? "", "utf8")).toBe(`${lines.join("\n")}\n`);
        expect(sourcesOf(await readSession(written.paths[0] ?? ""))).toEqual([...sources]);
      });
    });
  },
);

// A compaction boundary row, hanging from nothing and naming `logical` as the row the harness stood at.
function boundaryRow(uuid: string, logical: string): string {
  return row({
    uuid,
    parentUuid: null,
    logicalParentUuid: logical,
    type: "system",
    subtype: COMPACT_BOUNDARY,
    content: "Conversation compacted",
    isMeta: false,
    level: "info",
    message: undefined,
    timestamp: "2026-03-04T09:06:00.000Z",
    compactMetadata: {
      trigger: "manual",
      preTokens: 500,
      postTokens: 120,
      durationMs: 20,
      preservedMessages: { uuids: [], allUuids: [] },
    },
  });
}

// The summary row a boundary is followed by.
function summaryRow(uuid: string, parentUuid: string): string {
  return row({
    uuid,
    parentUuid,
    timestamp: "2026-03-04T09:06:00.000Z",
    message: { role: "user", content: "Colors and more were named." },
    isVisibleInTranscriptOnly: true,
    isCompactSummary: true,
  });
}

// A compaction starts a tree of its own (its boundary row hangs from nothing and names the row the harness stood
// at as its logical parent), so the pre-boundary tree is read from that row, whichever branch it is on, and the
// file's last-prompt row, written before the boundary, reaches the rows after it through the logical link
// (measured at 2.1.353, GAPS forked-chain). The boundary's logical parent stays where it was on write.
test.each([
  {
    name: "the branch written last",
    lines: [
      ...FORK_HEAD,
      ...FRUIT,
      ...ANIMAL,
      lastPrompt(UUIDS[5], "Name an animal."),
      boundaryRow(UUIDS[6], UUIDS[5]),
      summaryRow(UUIDS[7], UUIDS[6]),
    ],
    texts: [...HEAD_TEXTS, "Name an animal.", "Otter.", undefined],
    summaryAt: 4,
    carried: [
      [2, 2],
      [2, 3],
      [4, 6],
    ] as [number, number][],
    trailing: [] as number[],
  },
  {
    name: "the branch written first, the other left in the file before the boundary",
    lines: [
      ...FORK_HEAD,
      ...FRUIT,
      ...ANIMAL,
      lastPrompt(UUIDS[3], "Name a fruit."),
      boundaryRow(UUIDS[6], UUIDS[3]),
      summaryRow(UUIDS[7], UUIDS[6]),
    ],
    texts: [...HEAD_TEXTS, "Name a fruit.", "Pear.", undefined],
    summaryAt: 4,
    carried: [
      [4, 4],
      [4, 5],
      [4, 6],
    ] as [number, number][],
    trailing: [] as number[],
  },
  {
    name: "a boundary on the other branch than the last-prompt row names, which is no chain's",
    lines: [
      ...FORK_HEAD,
      ...FRUIT,
      ...ANIMAL,
      lastPrompt(UUIDS[3], "Name a fruit."),
      boundaryRow(UUIDS[6], UUIDS[5]),
      summaryRow(UUIDS[7], UUIDS[6]),
    ],
    texts: [...HEAD_TEXTS, "Name a fruit.", "Pear."],
    summaryAt: undefined,
    carried: [] as [number, number][],
    trailing: [4, 5, 6, 7, 8],
  },
])(
  "a fork before a compaction boundary reads the branch the boundary names, $name, and writes back byte for byte",
  async ({ lines, texts, summaryAt, carried, trailing }) => {
    await withSession(lines, async (path) => {
      const document = await readSession(path);
      const main = document.trajectory.trajectories[0];
      const steps = main?.steps ?? [];
      expect(firstTexts(document)).toEqual([...texts]);
      if (summaryAt !== undefined) {
        expect(steps[summaryAt]?.compaction?.summary).toBe("Colors and more were named.");
      }
      const parsed = lines.map((line) => JSON.parse(line) as StoreRow);
      const before = steps.flatMap((step, index) =>
        (recordOf(step)?.entries[0]?.before ?? []).map((kept) => [index, kept] as const),
      );
      expect(before).toEqual(carried.map(([step, at]) => [step, Arr.getUnsafe(parsed, at)]));
      expect(main === undefined ? undefined : recordOfTrajectory(main.trajectory)?.after).toEqual(
        trailing.map((at) => Arr.getUnsafe(parsed, at)),
      );
      expect(unsupportedFields(document.trajectory, WORKSPACE, document.blobs)).toEqual([]);
      await withScratch(async (home) => {
        const files = await writeChecked(document, profile(), placed(home));
        expect(readFileSync(files.paths[0] ?? "", "utf8")).toBe(readFileSync(path, "utf8"));
      });
    });
  },
);

// A prefix cut can take the row a carried branch hung from: the branch keeps the link it was read with, which
// then names no row of the file, so it stays off every chain and the file reads back as the cut trajectory says;
// a writer that made the branch a root would hand the next row to it, and the cut turns would come back as steps.
test("a carried branch whose anchor a prefix cut took stays off the chain on write and reads back as cut", async () => {
  const lines = [...FORK_HEAD, ...FRUIT, ...ANIMAL];
  await withSession(lines, async (path) => {
    const document = await readSession(path);
    const cut = withTrajectory(document, 0, (trajectory) => ({
      ...trajectory,
      trajectory: { ...trajectory.trajectory, start_time: trajectory.steps[2]?.start_time },
      steps: trajectory.steps.slice(2),
    }));
    await withScratch(async (home) => {
      const files = await writeChecked(cut, profile(), placed(home));
      const rows = await rowsOf<StoreRow>(files.paths[0] ?? "");
      expect(rows.map((kept) => [kept.uuid, kept.parentUuid])).toEqual([
        [UUIDS[2], UUIDS[1]],
        [UUIDS[3], UUIDS[2]],
        [UUIDS[4], null],
        [UUIDS[5], UUIDS[4]],
      ]);
      expect(firstTexts(await readSession(files.paths[0] ?? ""))).toEqual([
        "Name an animal.",
        "Otter.",
      ]);
    });
  });
});

// A prefix cut with the other branch trailing: the trailing branch keeps the link it was read with, naming the cut
// row, so it stays off the chain; a writer that hung it from the chain's last row would make it the harness's
// chain, the cut turns coming back as the resumed conversation.
test("a trailing branch whose anchor a prefix cut took stays off the chain the file reads back", async () => {
  const lines = [...FORK_HEAD, ...FRUIT, ...ANIMAL, lastPrompt(UUIDS[3], "Name a fruit.")];
  await withSession(lines, async (path) => {
    const document = await readSession(path);
    const cut = withTrajectory(document, 0, (trajectory) => ({
      ...trajectory,
      trajectory: { ...trajectory.trajectory, start_time: trajectory.steps[2]?.start_time },
      steps: trajectory.steps.slice(2),
    }));
    await withScratch(async (home) => {
      const files = await writeChecked(cut, profile(), placed(home));
      const rows = await rowsOf<StoreRow>(files.paths[0] ?? "");
      expect(rows.map((kept) => [kept.type, kept.uuid, kept.parentUuid])).toEqual([
        ["user", UUIDS[2], null],
        ["assistant", UUIDS[3], UUIDS[2]],
        ["user", UUIDS[4], UUIDS[1]],
        ["assistant", UUIDS[5], UUIDS[4]],
        ["last-prompt", undefined, undefined],
      ]);
      expect(firstTexts(await readSession(files.paths[0] ?? ""))).toEqual([
        "Name a fruit.",
        "Pear.",
      ]);
    });
  });
});

// The rules that read the rows off the chain read them as the drops leave the records: a record out of shape
// carries nothing, so a row that is no row among them never reaches a rule, and a call on such a branch holds no
// sidechain's meta.
test("a record out of shape among the rows off the chain carries nothing: no rule reads it, and a sidechain's meta naming its call goes", async () => {
  const spawn = response({
    uuid: UUIDS[3],
    parentUuid: UUIDS[2],
    timestamp: "2026-03-04T09:05:01.000Z",
    message: {
      ...responseMessage({
        type: "tool_use",
        id: "toolu_agent",
        name: "Agent",
        input: { description: "name a fruit", prompt: "Name a fruit." },
      }),
      id: "msg_d1",
    },
    apiBlockIndex: 0,
  });
  const lines = [...FORK_HEAD, FRUIT[0] ?? "", spawn, ...ANIMAL];
  await withSession(lines, async (path) => {
    const subagents = join(path.replace(".jsonl", ""), "subagents");
    mkdirSync(subagents, { recursive: true });
    writeFileSync(
      join(subagents, "agent-ab.jsonl"),
      `${row({ isSidechain: true, agentId: "ab", message: { role: "user", content: "Name a fruit." } })}\n`,
    );
    writeFileSync(
      join(subagents, "agent-ab.meta.json"),
      JSON.stringify({ agentType: "general-purpose", toolUseId: "toolu_agent" }),
    );
    const document = await readSession(path);
    // The animal prompt's record carries the fruit branch; a row that is no row among them puts the record out of shape.
    const broken = withStep(document, 2, (step) => {
      const payload = step.extensions?.[VERBATIM_EXTENSION_NAMESPACE] as JsonObject;
      const record = payload.record as JsonObject;
      const entries = record.entries as JsonObject[];
      const entry = Arr.getUnsafe(entries, 0);

      return {
        ...step,
        extensions: {
          ...step.extensions,
          [VERBATIM_EXTENSION_NAMESPACE]: {
            ...payload,
            record: { ...record, entries: [{ ...entry, before: [null] }] },
          },
        },
      };
    });
    const paths = unsupportedFields(broken.trajectory, WORKSPACE, broken.blobs).map(
      (field) => field.path,
    );
    expect(paths).toEqual([
      `steps[2].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record`,
      `trajectories[1].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record.meta`,
    ]);
  });
});

// The reader folds a file's rows into responses by message id over every row, the rows off the chain included, so
// a step given the id of a response on a carried branch would fold with it on the read back.
test("a step's response id that a row off the chain carries is refused by its path", async () => {
  const document = await readSession(FORKED_SESSION);
  const edited = withStep(document, 3, (step) => ({
    ...step,
    metrics: { ...step.metrics, response_id: "msg_703" },
  }));
  expect(
    unsupportedFields(edited.trajectory, WORKSPACE, edited.blobs).map((field) => field.path),
  ).toEqual(["steps[3].metrics.response_id"]);
});

// A step moved ahead of the row its carried rows hung from: the carried rows keep the link they were read with,
// wherever that row is now written, so they stay off the chain the reader takes.
test("a carried row keeps the link it was read with when the row it names is written later", async () => {
  const lines = [...FORK_HEAD, ...FRUIT, ...ANIMAL];
  await withSession(lines, async (path) => {
    const document = await readSession(path);
    const moved = withTrajectory(document, 0, (trajectory) => {
      const [hello, blue, animal, otter] = trajectory.steps;

      return { ...trajectory, steps: [hello, animal, blue, otter] as Step[] };
    });
    await withScratch(async (home) => {
      const files = await writeChecked(moved, profile(), placed(home));
      const rows = await rowsOf<StoreRow>(files.paths[0] ?? "");
      expect(rows.map((kept) => [kept.uuid, kept.parentUuid])).toEqual([
        [UUIDS[0], null],
        [UUIDS[2], UUIDS[1]],
        [UUIDS[3], UUIDS[2]],
        [UUIDS[4], UUIDS[0]],
        [UUIDS[1], UUIDS[4]],
        [UUIDS[5], UUIDS[1]],
      ]);
      expect(firstTexts(await readSession(files.paths[0] ?? ""))).toEqual([
        "hello",
        "Name an animal.",
        "Blue.",
        "Otter.",
      ]);
    });
  });
});

// The trailing rows off the chain write last under the trajectory's record; one repeating a uuid would write two
// rows under it, so it goes by its path and the others write.
test("a trailing row repeating a uuid is refused by its path", async () => {
  const lines = [...FORK_HEAD, ...FRUIT, ...ANIMAL, lastPrompt(UUIDS[3], "Name a fruit.")];
  await withSession(lines, async (path) => {
    const document = await readSession(path);
    const doubled = withTrajectory(document, 0, (trajectory) => {
      const header = trajectory.trajectory;
      const payload = header.extensions?.[VERBATIM_EXTENSION_NAMESPACE] as JsonObject;
      const record = payload.record as JsonObject;
      const after = record.after as JsonObject[];

      return {
        ...trajectory,
        trajectory: {
          ...header,
          extensions: {
            ...header.extensions,
            [VERBATIM_EXTENSION_NAMESPACE]: {
              ...payload,
              record: {
                ...record,
                after: [
                  Arr.getUnsafe(after, 0),
                  Arr.getUnsafe(after, 1),
                  Arr.getUnsafe(after, 1),
                  Arr.getUnsafe(after, 2),
                ],
              },
            },
          },
        },
      };
    });
    expect(
      unsupportedFields(doubled.trajectory, WORKSPACE, doubled.blobs).map((field) => [
        field.path,
        field.why,
      ]),
    ).toEqual([
      [`extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record.after[2]`, TRAILING_DUPLICATE],
    ]);
  });
});

// A sidechain spawned by a call on a branch off the chain: the call is no action of the trajectory, so the
// sidechain names no parent action, and its meta file, which names the call, stands on the record and writes back,
// since the call is still in the file.
test("a sidechain spawned on a branch off the chain keeps its meta, names no parent action, and writes back", async () => {
  const spawn = response({
    uuid: UUIDS[3],
    parentUuid: UUIDS[2],
    timestamp: "2026-03-04T09:05:01.000Z",
    message: {
      ...responseMessage({
        type: "tool_use",
        id: "toolu_agent",
        name: "Agent",
        input: { description: "name a fruit", prompt: "Name a fruit." },
      }),
      id: "msg_d1",
    },
    apiBlockIndex: 0,
  });
  const lines = [...FORK_HEAD, FRUIT[0] ?? "", spawn, ...ANIMAL];
  await withSession(lines, async (path) => {
    const subagents = join(path.replace(".jsonl", ""), "subagents");
    mkdirSync(subagents, { recursive: true });
    writeFileSync(
      join(subagents, "agent-ab.jsonl"),
      `${row({ isSidechain: true, agentId: "ab", message: { role: "user", content: "Name a fruit." } })}\n`,
    );
    const meta = { agentType: "general-purpose", toolUseId: "toolu_agent", model: "example-model" };
    writeFileSync(join(subagents, "agent-ab.meta.json"), JSON.stringify(meta));
    const document = await readSession(path);
    const [, sidechain] = document.trajectory.trajectories;
    expect(sidechain?.trajectory.parent_trajectory_id).toBe(OTHER_ID);
    expect(sidechain?.trajectory.parent_action_id).toBeUndefined();
    expect(sidechain?.trajectory.parent_step_id).toBeUndefined();
    expect(
      sidechain === undefined ? undefined : recordOfTrajectory(sidechain.trajectory)?.meta,
    ).toEqual(meta);
    expect(unsupportedFields(document.trajectory, WORKSPACE, document.blobs)).toEqual([]);
    await withScratch(async (home) => {
      const files = await writeChecked(document, profile(), placed(home));
      expect(files.paths).toHaveLength(3);
      expect(readFileSync(files.paths[0] ?? "", "utf8")).toBe(readFileSync(path, "utf8"));
      expect(JSON.parse(readFileSync(files.paths[2] ?? "", "utf8"))).toEqual(meta);
    });
  });
});

// The reader resumes a file from the row its last last-prompt row names (GAPS forked-chain); an edit that drops the
// named row's record mints the step's rows anew, so the reference would name no row and the file would resume from
// its last chain row, the trailing branch. The writer names the chain's own last row instead: the written file
// resumes the conversation the trajectory was read as, the other branch still trailing off the chain.
test("a step whose record the edit dropped keeps the conversation selected: the last-prompt row names the chain's last row written", async () => {
  const lines = [...FORK_HEAD, ...FRUIT, ...ANIMAL, lastPrompt(UUIDS[3], "Name a fruit.")];
  await withSession(lines, async (path) => {
    const document = await readSession(path);
    const fresh = withStep(document, 3, (step) => omit(step, ["extensions"]));
    expect(unsupportedFields(fresh.trajectory, WORKSPACE, fresh.blobs)).toEqual([]);
    await withScratch(async (home) => {
      const files = await writeChecked(fresh, profile(), placed(home));
      const rows = await rowsOf<StoreRow>(files.paths[0] ?? "");
      const pear = rows.find((kept) => kept.type === "assistant" && kept.parentUuid === UUIDS[2]);
      expect(typeof pear?.uuid).toBe("string");
      expect(pear?.uuid).not.toBe(UUIDS[3]);
      expect(rows.map((kept) => [kept.type, kept.parentUuid])).toEqual([
        ["user", null],
        ["assistant", UUIDS[0]],
        ["user", UUIDS[1]],
        ["assistant", UUIDS[2]],
        ["user", UUIDS[1]],
        ["assistant", UUIDS[4]],
        ["last-prompt", undefined],
      ]);
      expect(rows.at(-1)?.leafUuid).toBe(pear?.uuid);
      expect(firstTexts(await readSession(files.paths[0] ?? ""))).toEqual([
        ...HEAD_TEXTS,
        "Name a fruit.",
        "Pear.",
      ]);
    });
  });
});

// The writer reads the rows it built back by the reader's own rule before any is written (GAPS forked-chain): an
// edit that moves the row a carried branch hangs from below the row the last-prompt row names, or drops that row
// while the branch trails the file, would hand the harness and the reader a conversation the trajectory does not
// hold, so the first row out of place refuses by name and nothing is written. The control is the file as read.
test.each([
  {
    name: "the steps reordered so the trailing branch hangs below the row the last-prompt row names",
    edit: (document: SessionDocument) =>
      withTrajectory(document, 0, (trajectory) => {
        const [hello, blue, fruit, pear] = trajectory.steps;

        return { ...trajectory, steps: [hello, fruit, pear, blue] as Step[] };
      }),
    refused: new RegExp(
      `row ${UUIDS[4]} \\(line 5\\) is a row the trajectory was read with off the chain, which the reader would now resume through`,
    ),
  },
  {
    name: "the last-prompt row dropped while the other branch trails the file",
    edit: (document: SessionDocument) =>
      withTrajectory(document, 0, (trajectory) => {
        const header = trajectory.trajectory;
        const payload = header.extensions?.[VERBATIM_EXTENSION_NAMESPACE] as JsonObject;
        const record = payload.record as JsonObject;
        const after = record.after as JsonObject[];

        return {
          ...trajectory,
          trajectory: {
            ...header,
            extensions: {
              ...header.extensions,
              [VERBATIM_EXTENSION_NAMESPACE]: {
                ...payload,
                record: { ...record, after: after.slice(0, 2) },
              },
            },
          },
        };
      }),
    refused: new RegExp(
      `row ${UUIDS[2]} \\(line 3\\) is a step's row, which the reader would now leave off the chain`,
    ),
  },
])(
  "a write whose file would resume another conversation than the trajectory holds refuses by name: $name",
  async ({ edit, refused }) => {
    const lines = [...FORK_HEAD, ...FRUIT, ...ANIMAL, lastPrompt(UUIDS[3], "Name a fruit.")];
    await withSession(lines, async (path) => {
      const document = await readSession(path);
      const edited = edit(document);
      expect(unsupportedFields(edited.trajectory, WORKSPACE, edited.blobs)).toEqual([]);
      await withScratch(async (home) => {
        await expect(writeUnder(edited, profile(), placed(home))).rejects.toThrow(refused);
        expect(readdirSync(home)).toEqual([]);
        const files = await writeChecked(document, profile(), placed(home));
        expect(readFileSync(files.paths[0] ?? "", "utf8")).toBe(readFileSync(path, "utf8"));
      });
    });
  },
);

// A call the edit leaves unanswered (its output and record gone) writes no result row; a carried row answering it
// would then be the first result row in the file for the call, which the harness sends and the reader pulls onto
// the chain (GAPS forked-chain), so the walk names it, and the file written without it reads back with the call
// unanswered. Here it is the only row carried at its place, so the record goes whole by the walk's own rule (a
// record standing with the place emptied is unmeasured), and the CLI's one drop must write; the control keeps the output.
test("a carried result row answering a call the edit left unanswered, the only row at its place, takes its record with it, and the file written without it reads back with the call unanswered", async () => {
  const lines = [
    ...PARALLEL_HEAD,
    resultRow(UUIDS[4], UUIDS[2], "toolu_pa", "first", "2026-03-04T09:00:02.500Z"),
    resultRow(UUIDS[5], UUIDS[2], "toolu_pa", "second", "2026-03-04T09:00:02.000Z"),
    SECOND_RESULT,
    PARALLEL_DONE,
  ];
  await withSession(lines, async (path) => {
    const document = await readSession(path);
    const unanswered = withStep(document, 1, (step) =>
      withAction(step, 0, (action) => omit(action, ["output", "end_time", "extensions"])),
    );
    const recordAt = `steps[1].actions[1].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record`;
    expect(
      unsupportedFields(unanswered.trajectory, WORKSPACE, unanswered.blobs).map((field) => [
        field.path,
        field.why,
      ]),
    ).toEqual([[recordAt, CARRIED_ANSWERS.action]]);
    expect(unsupportedFields(document.trajectory, WORKSPACE, document.blobs)).toEqual([]);
    const refusal = refusalOf(harness.name, unanswered.trajectory, (trajectory) =>
      unsupportedFields(trajectory, WORKSPACE, unanswered.blobs),
    );
    expect(refusal?.paths).toEqual(["steps[1].actions[1].extensions"]);
    const reduced = {
      ...unanswered,
      trajectory: withoutFields(unanswered.trajectory, refusal?.paths ?? []),
    };
    await withScratch(async (home) => {
      const files = await writeChecked(reduced, profile(), placed(home));
      const rows = await rowsOf<StoreRow>(files.paths[0] ?? "");
      expect(rows.flatMap(resultIdsOf)).toEqual(["toolu_pb"]);
      const back = await readSession(files.paths[0] ?? "");
      expect(
        back.trajectory.trajectories[0]?.steps[1]?.actions?.map((action) => [
          action.action_id,
          action.output,
        ]),
      ).toEqual([
        ["toolu_pa", undefined],
        ["toolu_pb", [{ type: "text", text: "two" }]],
      ]);
    });
  });
});

// A path names an entry by the document's order, where every reader of the rows takes file order (recordOf): a
// record whose entries the document lists last row first carries the second result before its second-listed
// entry, and the refusal names that entry, so the CLI's drop takes the carried row and nothing else.
test("a carried answer riding on a record whose entries the document lists in another order is refused at the entry the document lists it under", async () => {
  const [hello, call, one, two, stray, done, more] = UUIDS;
  const lines = [
    row({ uuid: hello }),
    callResponse(call, hello, "toolu_x", 0),
    resultRow(one, call, "toolu_x", "one", "2026-03-04T09:00:02.000Z"),
    resultRow(two, call, "toolu_x", "two", "2026-03-04T09:00:02.500Z"),
    textResponse(stray, two, "msg_s", "A stray reply.", "2026-03-04T09:00:02.750Z"),
    textResponse(done, one, "msg_b", "Done.", "2026-03-04T09:00:03.000Z"),
    response({
      uuid: more,
      parentUuid: done,
      timestamp: "2026-03-04T09:00:03.000Z",
      message: {
        ...responseMessage({ type: "text", text: "More." }),
        id: "msg_b",
        stop_reason: "end_turn",
      },
      apiBlockIndex: 1,
    }),
  ];
  await withSession(lines, async (path) => {
    const document = await readSession(path);
    const steps = document.trajectory.trajectories[0]?.steps ?? [];
    expect(
      steps[2] === undefined
        ? undefined
        : recordOf(steps[2])?.entries.map((entry) => entry.before.length),
    ).toEqual([2, 0]);
    const reversed = withStep(
      document,
      2,
      (step) =>
        updateInUnsafe(
          step,
          ["extensions", VERBATIM_EXTENSION_NAMESPACE, "record", "entries"],
          (entries: readonly unknown[]) => [...entries].reverse(),
        ) as Step,
    );
    // The step's end went with its one result row, so it goes too; the carried row is the one finding left.
    const unanswered = withStep(reversed, 1, (step) =>
      omit(
        withAction(step, 0, (action) => omit(action, ["output", "end_time", "extensions"])),
        ["end_time"],
      ),
    );
    const carriedAt = `steps[2].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record.entries[1].before[0]`;
    expect(
      unsupportedFields(unanswered.trajectory, WORKSPACE, unanswered.blobs).map((field) => [
        field.path,
        field.why,
      ]),
    ).toEqual([[carriedAt, CARRIED_ANSWER]]);
    const refusal = refusalOf(harness.name, unanswered.trajectory, (trajectory) =>
      unsupportedFields(trajectory, WORKSPACE, unanswered.blobs),
    );
    expect(refusal?.paths).toEqual([carriedAt]);
    const reduced = {
      ...unanswered,
      trajectory: withoutFields(unanswered.trajectory, refusal?.paths ?? []),
    };
    await withScratch(async (home) => {
      const files = await writeChecked(reduced, profile(), placed(home));
      const rows = await rowsOf<StoreRow>(files.paths[0] ?? "");
      expect(rows.flatMap(resultIdsOf)).toEqual([]);
      const back =
        (await readSession(files.paths[0] ?? "")).trajectory.trajectories[0]?.steps ?? [];
      expect(back[1]?.actions?.map((action) => [action.action_id, action.output])).toEqual([
        ["toolu_x", undefined],
      ]);
      expect(
        back[2]?.content?.map((part) => (part.type === "text" ? part.text : part.type)),
      ).toEqual(["Done.", "More."]);
    });
  });
});

// A list the walk refused whole (here against its markers' order: a call no part names, listed before one a
// marker names) was never validated member by member, so a record under it is read by no rule: the carried-row
// walk passes over it as it passes over a record refused whole, and the walk gives back the list's refusal
// instead of failing on the record's shape.
test("a record out of shape under an actions list refused whole is read by no rule: the list's refusal comes back and the step writes without it", async () => {
  await withSession(FORK_HEAD, async (path) => {
    const document = await readSession(path);
    const call = (action_id: string): Action => ({
      action_id,
      name: "Bash",
      arguments: { command: "true" },
      output: [{ type: "text", text: "ok" }],
    });
    const misordered = withStep(document, 1, (step) => ({
      ...step,
      content: [...(step.content ?? []), { type: "action", action_id: "toolu_y" }],
      actions: [
        {
          ...call("toolu_x"),
          extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { record: { entries: "not-an-array" } } },
        },
        call("toolu_y"),
      ],
    }));
    const refused = unsupportedFields(misordered.trajectory, WORKSPACE, misordered.blobs);
    expect(refused.map((field) => [field.path, field.why])).toEqual([
      ["steps[1].actions", ACTION_ORDER],
      ["steps[1].content[1]", ACTION_ORDER],
    ]);
    const reduced = {
      ...misordered,
      trajectory: withoutFields(
        misordered.trajectory,
        refused.map((field) => field.path),
      ),
    };
    await withScratch(async (home) => {
      const files = await writeChecked(reduced, profile(), placed(home));
      expect(firstTexts(await readSession(files.paths[0] ?? ""))).toEqual(HEAD_TEXTS);
    });
  });
});

// A record is judged over every place it carries rows at: one place emptied takes the record whole, and a row
// answering at another place of the same record is named nowhere beneath it, so no path sits under a record
// refused whole and the one drop writes.
test("a record carrying a lone answer at one place and an answer among other rows at another goes whole, nothing named beneath it", async () => {
  const [hello, call, one, two, done, three, stray, more] = UUIDS;
  const lines = [
    row({ uuid: hello }),
    callResponse(call, hello, "toolu_x", 0),
    resultRow(one, call, "toolu_x", "one", "2026-03-04T09:00:02.000Z"),
    resultRow(two, call, "toolu_x", "two", "2026-03-04T09:00:02.500Z"),
    textResponse(done, one, "msg_b", "Done.", "2026-03-04T09:00:03.000Z"),
    resultRow(three, call, "toolu_x", "three", "2026-03-04T09:00:03.250Z"),
    textResponse(stray, three, "msg_s", "A stray reply.", "2026-03-04T09:00:03.500Z"),
    response({
      uuid: more,
      parentUuid: done,
      timestamp: "2026-03-04T09:00:04.000Z",
      message: {
        ...responseMessage({ type: "text", text: "More." }),
        id: "msg_b",
        stop_reason: "end_turn",
      },
      apiBlockIndex: 1,
    }),
  ];
  await withSession(lines, async (path) => {
    const document = await readSession(path);
    const steps = document.trajectory.trajectories[0]?.steps ?? [];
    expect(
      steps[2] === undefined
        ? undefined
        : recordOf(steps[2])?.entries.map((entry) => entry.before.length),
    ).toEqual([1, 2]);
    const unanswered = unansweredCall(document);
    const recordAt = `steps[2].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record`;
    expect(
      unsupportedFields(unanswered.trajectory, WORKSPACE, unanswered.blobs).map((field) => [
        field.path,
        field.why,
      ]),
    ).toEqual([[recordAt, CARRIED_ANSWERS.step]]);
    const { paths } = expectOnePass(
      (trajectory) => unsupportedFields(trajectory, WORKSPACE, unanswered.blobs),
      unanswered.trajectory,
      "a lone answer at one place, one among others at another",
    );
    expect(paths).toEqual(["steps[2].extensions"]);
  });
});

// The step whose one call the edit leaves unanswered: its output, its record and the step's end gone with it.
function unansweredCall(document: SessionDocument): SessionDocument {
  return withStep(document, 1, (step) =>
    omit(
      withAction(step, 0, (action) => omit(action, ["output", "end_time", "extensions"])),
      ["end_time"],
    ),
  );
}

// The carried-answer rule runs before the rules that read the records, so a record it takes whole is gone to
// them on the same pass: the header reads its prompt and tools off no shape row the record carried, a sidechain's
// meta names a call no row makes, and a response id a carried row had no longer blocks a step's. Each is one pass
// (the one-pass law), where a rule reading the record first would name the field on the second pass alone.
test.each([
  {
    name: "the file's last request shape, which the header's instructions and tools read from",
    extra: (): string => shape("Be brief."),
    sidechain: false,
    edit: (document: SessionDocument): SessionDocument => document,
    paths: ["agent.system_instructions", "agent.tools", "steps[2].extensions"],
  },
  {
    name: "a call on the carried branch that spawned a sidechain, whose meta names it",
    extra: (uuid: string, parentUuid: string): string =>
      response({
        uuid,
        parentUuid,
        timestamp: "2026-03-04T09:00:03.500Z",
        message: {
          ...responseMessage({
            type: "tool_use",
            id: "toolu_agent",
            name: "Agent",
            input: { description: "look", prompt: "Look." },
          }),
          id: "msg_s",
        },
        apiBlockIndex: 0,
      }),
    sidechain: true,
    edit: (document: SessionDocument): SessionDocument => document,
    paths: [
      "steps[2].extensions",
      `trajectories[1].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record.meta`,
    ],
  },
  {
    name: "a response on the carried branch whose id a live step is given",
    extra: (uuid: string, parentUuid: string): string =>
      textResponse(uuid, parentUuid, "msg_dup", "A stray reply.", "2026-03-04T09:00:03.500Z"),
    sidechain: false,
    edit: (document: SessionDocument): SessionDocument =>
      withStep(document, 2, (step) => ({
        ...step,
        metrics: { ...step.metrics, response_id: "msg_dup" },
      })),
    paths: ["steps[2].extensions"],
  },
])(
  "a record taken whole for its carried answer is gone to the later rules on the same pass: $name",
  async ({ extra, sidechain, edit, paths }) => {
    const [hello, call, one, two, done, other, more] = UUIDS;
    const lines = [
      row({ uuid: hello }),
      callResponse(call, hello, "toolu_x", 0),
      resultRow(one, call, "toolu_x", "one", "2026-03-04T09:00:02.000Z"),
      resultRow(two, call, "toolu_x", "two", "2026-03-04T09:00:02.500Z"),
      textResponse(done, one, "msg_b", "Done.", "2026-03-04T09:00:03.000Z"),
      extra(other, two),
      response({
        uuid: more,
        parentUuid: done,
        timestamp: "2026-03-04T09:00:04.000Z",
        message: {
          ...responseMessage({ type: "text", text: "More." }),
          id: "msg_b",
          stop_reason: "end_turn",
        },
        apiBlockIndex: 1,
      }),
    ];
    await withSession(lines, async (path) => {
      if (sidechain) {
        const subagents = join(path.replace(".jsonl", ""), "subagents");
        mkdirSync(subagents, { recursive: true });
        writeFileSync(
          join(subagents, "agent-ab.jsonl"),
          `${row({ isSidechain: true, agentId: "ab", message: { role: "user", content: "Look." } })}\n`,
        );
        writeFileSync(
          join(subagents, "agent-ab.meta.json"),
          JSON.stringify({ agentType: "general-purpose", toolUseId: "toolu_agent" }),
        );
      }
      const document = await readSession(path);
      expect(unsupportedFields(document.trajectory, WORKSPACE, document.blobs)).toEqual([]);
      const edited = edit(unansweredCall(document));
      const found = expectOnePass(
        (trajectory) => unsupportedFields(trajectory, WORKSPACE, edited.blobs),
        edited.trajectory,
        "a record taken whole for its carried answer",
      );
      expect(found.paths.toSorted()).toEqual(paths.toSorted());
    });
  },
);

// A record the carried-answers rule takes whole is decided before the step walk reads it (the walk runs again with
// the verdict), so a step rule that read the record names what it then reads on the same pass: a tail on a result
// row whose record went (unheld), an attachment whose record went (its row then a meta row, the mark not carried),
// and a response whose end moved with the rows the record placed. Each is one pass (the one-pass law).
test.each([
  {
    name: "a tail on the result row of a record the rule takes",
    lines: [
      row({ uuid: UUIDS[0] }),
      callResponse(UUIDS[1], UUIDS[0], "toolu_a", 0),
      callResponse(UUIDS[2], UUIDS[1], "toolu_b", 1),
      resultRow(UUIDS[3], UUIDS[1], "toolu_a", "A", "2026-03-04T09:00:02.000Z"),
      resultRow(UUIDS[4], UUIDS[1], "toolu_a", "A2", "2026-03-04T09:00:02.500Z"),
      row({
        uuid: UUIDS[5],
        parentUuid: UUIDS[3],
        timestamp: "2026-03-04T09:00:03.000Z",
        message: {
          role: "user",
          content: [
            { tool_use_id: "toolu_b", type: "tool_result", content: "B" },
            { type: "text", text: "and then" },
          ],
        },
        sourceToolAssistantUUID: UUIDS[2],
      }),
    ],
    sources: ["user", "agent", "user"],
    paths: ["steps[1].actions[1].extensions", "steps[2].extensions"],
  },
  {
    name: "an attachment whose record carried the lone answer",
    lines: [
      row({ uuid: UUIDS[0] }),
      callResponse(UUIDS[1], UUIDS[0], "toolu_a", 0),
      resultRow(UUIDS[2], UUIDS[1], "toolu_a", "A", "2026-03-04T09:00:02.000Z"),
      resultRow(UUIDS[3], UUIDS[1], "toolu_a", "A2", "2026-03-04T09:00:02.500Z"),
      row({
        uuid: UUIDS[4],
        parentUuid: UUIDS[2],
        type: "attachment",
        attachment: { type: "date", date: "2026-03-04" },
        rendered: [
          { content: "<system-reminder>\nToday's date is 2026-03-04.\n</system-reminder>" },
        ],
        renderedRole: "system",
        message: undefined,
        timestamp: "2026-03-04T09:00:03.000Z",
      }),
    ],
    sources: ["user", "agent", "system"],
    // The response's one result went with the answer, so its end has no row: the walk's own rule, on the same pass.
    paths: ["steps[1].end_time", "steps[2].content[0].extensions", "steps[2].extensions"],
  },
  {
    name: "a response whose end moves with the rows its record placed",
    lines: [
      row({ uuid: UUIDS[0] }),
      response({
        uuid: UUIDS[1],
        parentUuid: UUIDS[0],
        timestamp: "2026-03-04T09:00:00.500Z",
        message: { ...responseMessage({ type: "text", text: "Running both." }), id: "msg_p1" },
        apiBlockIndex: 0,
      }),
      callResponse(UUIDS[2], UUIDS[1], "toolu_a", 1),
      callResponse(UUIDS[3], UUIDS[2], "toolu_b", 2),
      resultRow(UUIDS[4], UUIDS[2], "toolu_a", "A", "2026-03-04T09:00:01.000Z"),
      resultRow(UUIDS[5], UUIDS[3], "toolu_b", "B", "2026-03-04T09:00:02.000Z"),
      resultRow(UUIDS[6], UUIDS[2], "toolu_a", "A2", "2026-03-04T09:00:03.000Z"),
      response({
        uuid: UUIDS[7],
        parentUuid: UUIDS[5],
        timestamp: "2026-03-04T09:00:04.000Z",
        message: {
          ...responseMessage({ type: "text", text: "Done." }),
          id: "msg_p1",
          stop_reason: "end_turn",
        },
        apiBlockIndex: 3,
      }),
    ],
    sources: ["user", "agent"],
    paths: ["steps[1].end_time", "steps[1].extensions"],
  },
])(
  "a step rule that read a record the carried-answers rule takes names its field on the same pass: $name",
  async ({ lines, sources, paths }) => {
    await withSession(lines, async (path) => {
      const document = await readSession(path);
      expect((document.trajectory.trajectories[0]?.steps ?? []).map((step) => step.source)).toEqual(
        [...sources],
      );
      expect(unsupportedFields(document.trajectory, WORKSPACE, document.blobs)).toEqual([]);
      const edited = withStep(document, 1, (step) =>
        withAction(step, 0, (action) => omit(action, ["output", "end_time", "extensions"])),
      );
      const found = expectOnePass(
        (trajectory) => unsupportedFields(trajectory, WORKSPACE, edited.blobs),
        edited.trajectory,
        "a step rule reading a record the carried-answers rule takes",
      );
      expect(found.paths.toSorted()).toEqual(paths.toSorted());
    });
  },
);

// A sidechain whose id carries a path separator has no transcript of its own: its record names the one it was
// read from, and the record going (its trailing rows one carried answer) asks the destination question again on
// the same pass, so the sidechain goes whole as one with no destination, never a crash in a later rule.
test("a sidechain whose record goes for its carried answer and whose id names no transcript goes whole on the one pass", async () => {
  const sidechain = { isSidechain: true, agentId: "bad/id" };
  const lines = [
    row({ uuid: uuid(11), message: { role: "user", content: "Look." }, ...sidechain }),
    response({
      uuid: uuid(12),
      parentUuid: uuid(11),
      timestamp: "2026-03-04T09:00:01.000Z",
      message: responseMessage({
        type: "tool_use",
        id: "toolu_sa",
        name: "Bash",
        input: { command: "ls" },
      }),
      apiBlockIndex: 0,
      ...sidechain,
    }),
    row({
      uuid: uuid(13),
      parentUuid: uuid(12),
      timestamp: "2026-03-04T09:00:02.000Z",
      message: {
        role: "user",
        content: [{ tool_use_id: "toolu_sa", type: "tool_result", content: "A" }],
      },
      sourceToolAssistantUUID: uuid(12),
      ...sidechain,
    }),
    lastPrompt(uuid(14), "Look."),
    response({
      uuid: uuid(14),
      parentUuid: uuid(13),
      timestamp: "2026-03-04T09:00:03.000Z",
      message: {
        ...responseMessage({ type: "text", text: "Done." }),
        id: "msg_sb",
        stop_reason: "end_turn",
      },
      apiBlockIndex: 0,
      ...sidechain,
    }),
    row({
      uuid: uuid(15),
      parentUuid: uuid(12),
      timestamp: "2026-03-04T09:00:04.000Z",
      message: {
        role: "user",
        content: [{ tool_use_id: "toolu_sa", type: "tool_result", content: "A2" }],
      },
      sourceToolAssistantUUID: uuid(12),
      ...sidechain,
    }),
  ];
  await withSession([row({ uuid: UUIDS[0] })], async (path) => {
    const subagents = join(path.replace(".jsonl", ""), "subagents");
    mkdirSync(subagents, { recursive: true });
    writeFileSync(join(subagents, "agent-ok.jsonl"), `${lines.join("\n")}\n`);
    const document = await readSession(path);
    const [, aside] = document.trajectory.trajectories;
    expect(aside?.trajectory_id).toBe("bad/id");
    expect(
      aside === undefined ? undefined : recordOfTrajectory(aside.trajectory)?.after,
    ).toHaveLength(1);
    expect(unsupportedFields(document.trajectory, WORKSPACE, document.blobs)).toEqual([]);
    const edited = withStep(
      document,
      1,
      (step) =>
        omit(
          withAction(step, 0, (action) => omit(action, ["output", "end_time", "extensions"])),
          ["end_time"],
        ),
      1,
    );
    expect(
      unsupportedFields(edited.trajectory, WORKSPACE, edited.blobs).map((field) => [
        field.path,
        field.why,
      ]),
    ).toEqual([["trajectories[1]", NO_DESTINATION]]);
    expectOnePass(
      (trajectory) => unsupportedFields(trajectory, WORKSPACE, edited.blobs),
      edited.trajectory,
      "a sidechain with no destination once its record goes",
    );
  });
});

// The rows trailing the file are the trajectory record's: one carried answer alone there takes that record, with
// the trajectory's own reason, and the file written without it ends at the last step's rows.
test("a lone carried answer trailing the file takes the trajectory's record with the trajectory's reason", async () => {
  const lines = [
    row({ uuid: UUIDS[0] }),
    callResponse(UUIDS[1], UUIDS[0], "toolu_x", 0),
    resultRow(UUIDS[2], UUIDS[1], "toolu_x", "A", "2026-03-04T09:00:02.000Z"),
    lastPrompt(UUIDS[3], "hello"),
    textResponse(UUIDS[3], UUIDS[2], "msg_b", "Done.", "2026-03-04T09:00:03.000Z"),
    resultRow(UUIDS[4], UUIDS[1], "toolu_x", "A2", "2026-03-04T09:00:04.000Z"),
  ];
  await withSession(lines, async (path) => {
    const document = await readSession(path);
    const main = document.trajectory.trajectories[0];
    expect(
      main === undefined ? undefined : recordOfTrajectory(main.trajectory)?.after,
    ).toHaveLength(1);
    const edited = unansweredCall(document);
    const recordAt = `extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record`;
    expect(
      unsupportedFields(edited.trajectory, WORKSPACE, edited.blobs).map((field) => [
        field.path,
        field.why,
      ]),
    ).toEqual([[recordAt, CARRIED_ANSWERS.trajectory]]);
    const { paths, reduced } = expectOnePass(
      (trajectory) => unsupportedFields(trajectory, WORKSPACE, edited.blobs),
      edited.trajectory,
      "a lone carried answer trailing the file",
    );
    expect(paths).toEqual([recordAt]);
    await withScratch(async (home) => {
      const files = await writeChecked({ ...edited, trajectory: reduced }, profile(), placed(home));
      const rows = await rowsOf<StoreRow>(files.paths[0] ?? "");
      expect(rows.map((kept) => kept.type)).toEqual([
        "user",
        "assistant",
        "last-prompt",
        "assistant",
      ]);
      const back =
        (await readSession(files.paths[0] ?? "")).trajectory.trajectories[0]?.steps ?? [];
      expect(back[1]?.actions?.map((action) => [action.action_id, action.output])).toEqual([
        ["toolu_x", undefined],
      ]);
    });
  });
});

// A carried result row keeps the source link it was read with, as it keeps its parent: one naming a row that
// holds no call, or no row of the file at all, stays as read (the chain's own would be recomputed from the row
// holding the call), and one naming a row re-identified since follows it.
test("a carried result row's source link is written as read: kept where it names a row holding no call or no row, following a row re-identified", async () => {
  const strayOf = (source: string): string =>
    row({
      uuid: UUIDS[5],
      parentUuid: UUIDS[2],
      timestamp: "2026-03-04T09:00:02.000Z",
      message: {
        role: "user",
        content: [{ tool_use_id: "toolu_pa", type: "tool_result", content: "second" }],
      },
      sourceToolAssistantUUID: source,
    });
  const linesWith = (stray: string): string[] => [
    ...PARALLEL_HEAD,
    resultRow(UUIDS[4], UUIDS[2], "toolu_pa", "first", "2026-03-04T09:00:02.500Z"),
    stray,
    SECOND_RESULT,
    PARALLEL_DONE,
  ];
  const sourceOf = (rows: readonly StoreRow[]): unknown =>
    rows.find((kept) => kept.uuid === UUIDS[5])?.sourceToolAssistantUUID;
  // UUIDS[7] is the last reply's row, which holds no call; uuid(99) is no row of the file.
  for (const source of [UUIDS[7], uuid(99)]) {
    await withSession(linesWith(strayOf(source)), async (path) => {
      const document = await readSession(path);
      await withScratch(async (home) => {
        const files = await writeChecked(document, profile(), placed(home));
        expect(sourceOf(await rowsOf<StoreRow>(files.paths[0] ?? ""))).toBe(source);
      });
    });
  }
  await withSession(linesWith(strayOf(UUIDS[2])), async (path) => {
    const document = await readSession(path);
    const edited = withStep(document, 1, (step) => ({
      ...step,
      content: [...(step.content ?? []), APPENDED],
    }));
    await withScratch(async (home) => {
      const files = await writeChecked(edited, profile(), placed(home));
      const rows = await rowsOf<StoreRow>(files.paths[0] ?? "");
      const holder = rows.find((kept) => callIdsOf(kept).includes("toolu_pa"));
      expect(typeof holder?.uuid).toBe("string");
      expect(holder?.uuid).not.toBe(UUIDS[2]);
      expect(sourceOf(rows)).toBe(holder?.uuid);
      expect(rows.find((kept) => kept.uuid === UUIDS[5])?.parentUuid).toBe(holder?.uuid);
    });
  });
});

// A carried compaction boundary names the row the harness stood at by its logical parent; where an edit
// re-identifies that row (a block appended renders the response anew), the boundary follows it as a carried row's
// parent link does, so the branch it opens keeps its anchor and stays off the chain the fruit turn resumes.
test("a carried boundary's logical parent follows the row it names when that row is re-identified", async () => {
  const lines = [
    ...FORK_HEAD,
    boundaryRow(UUIDS[6], UUIDS[1]),
    summaryRow(UUIDS[7], UUIDS[6]),
    ...FRUIT,
  ];
  await withSession(lines, async (path) => {
    const document = await readSession(path);
    const texts = [...HEAD_TEXTS, "Name a fruit.", "Pear."];
    expect(firstTexts(document)).toEqual(texts);
    const edited = withStep(document, 1, (step) => ({
      ...step,
      content: [...(step.content ?? []), APPENDED],
    }));
    await withScratch(async (home) => {
      const files = await writeChecked(edited, profile(), placed(home));
      const rows = await rowsOf<StoreRow>(files.paths[0] ?? "");
      const blue = rows.find((kept) => kept.type === "assistant" && kept.parentUuid === UUIDS[0]);
      const boundary = rows.find((kept) => kept.type === "system");
      expect(typeof blue?.uuid).toBe("string");
      expect(blue?.uuid).not.toBe(UUIDS[1]);
      expect(boundary?.logicalParentUuid).toBe(blue?.uuid);
      expect(firstTexts(await readSession(files.paths[0] ?? ""))).toEqual(texts);
    });
  });
});

// The scans the writer runs over a response's rows pass over the carried rows: a response's end lands on its own
// last row, never on a stray reply carried among them, and an untimed notice placed back takes the time of the
// chain row before it, never a carried row's.
test("a carried row among a response's rows keeps its time: the response's end never lands on it, and an untimed notice never takes its time", async () => {
  const at = (second: number) => `2026-03-04T09:00:0${second}.000Z`;
  const stray = textResponse(UUIDS[2], UUIDS[1], "msg_x1", "A stray reply.", at(9));
  const ended = [
    row({ uuid: UUIDS[0], timestamp: at(0) }),
    response({
      uuid: UUIDS[1],
      parentUuid: UUIDS[0],
      message: responseMessage({ type: "text", text: "One." }),
      apiBlockIndex: 0,
      timestamp: at(1),
    }),
    stray,
    response({
      uuid: UUIDS[3],
      parentUuid: UUIDS[1],
      message: responseMessage({ type: "text", text: "Two." }),
      apiBlockIndex: 1,
      timestamp: at(3),
    }),
    row({
      uuid: UUIDS[4],
      parentUuid: UUIDS[3],
      message: { role: "user", content: "next" },
      timestamp: at(4),
    }),
  ];
  await withSession(ended, async (path) => {
    const document = await readSession(path);
    expect(firstTexts(document)).toEqual(["hello", "One.", "next"]);
    const shortened = withStep(document, 1, (step) => ({
      ...step,
      content: (step.content ?? []).slice(0, 1),
      end_time: step.start_time,
    }));
    await withScratch(async (home) => {
      const files = await writeChecked(shortened, profile(), placed(home));
      const rows = await rowsOf<StoreRow>(files.paths[0] ?? "");
      expect(rows.map((kept) => [kept.type, kept.timestamp])).toEqual([
        ["user", at(0)],
        ["assistant", at(1)],
        ["assistant", at(9)],
        ["user", at(4)],
      ]);
      expect(firstTexts(await readSession(files.paths[0] ?? ""))).toEqual([
        "hello",
        "One.",
        "next",
      ]);
    });
  });

  const noticed = [
    row({ uuid: UUIDS[0], timestamp: at(0) }),
    response({
      uuid: UUIDS[1],
      parentUuid: UUIDS[0],
      message: responseMessage({ type: "text", text: "Looking." }),
      apiBlockIndex: 0,
      timestamp: at(1),
    }),
    stray,
    response({
      uuid: UUIDS[3],
      parentUuid: UUIDS[1],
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
      UUIDS[4],
      UUIDS[3],
      { content: "A note.", level: "info", isMeta: false },
      at(3),
    ),
    row({
      uuid: UUIDS[5],
      parentUuid: UUIDS[4],
      message: {
        role: "user",
        content: [{ tool_use_id: "toolu_e1", type: "tool_result", content: "ok" }],
      },
      sourceToolAssistantUUID: UUIDS[3],
      timestamp: at(4),
    }),
  ];
  await withSession(noticed, async (path) => {
    const untimed = withStep(await readSession(path), 2, (step) => omit(step, ["start_time"]));
    const edited = withStep(untimed, 1, (step) => ({
      ...step,
      content: [...(step.content ?? []), APPENDED],
    }));
    await withScratch(async (home) => {
      const files = await writeChecked(edited, profile(), placed(home));
      const rows = await rowsOf<StoreRow>(files.paths[0] ?? "");
      const noticeAt = rows.findIndex((kept) => kept.type === "system");
      const liveBefore = rows
        .slice(0, noticeAt)
        .findLast((kept) => kept.type === "assistant" && kept.uuid !== UUIDS[2]);
      expect(rows[noticeAt - 1]?.uuid).toBe(UUIDS[2]);
      expect(rows[noticeAt - 1]?.timestamp).toBe(at(9));
      expect(rows[noticeAt]?.timestamp).toBe(liveBefore?.timestamp);
      expect(rows[noticeAt]?.timestamp).not.toBe(at(9));
    });
  });
});

/** The conversation a document holds, as the harness and the derive read it: each step's source, texts, calls with their answers, and summary. */
function skeletonOf(document: SessionDocument): unknown[] {
  return (document.trajectory.trajectories[0]?.steps ?? []).map((step) => [
    step.source,
    (step.content ?? []).map((part) => (part.type === "text" ? part.text : part.type)),
    (step.actions ?? []).map((action) => [
      action.action_id,
      action.errored,
      action.output?.map((part) => (part.type === "text" ? part.text : part.type)),
    ]),
    step.compaction?.summary,
  ]);
}

/** One kind of edit: how it changes a step (none where the step has no such thing), and, where it sets a field the read back must carry, that field's value on a step and the value set. */
interface EditKind {
  readonly edit: (step: Step) => Step | undefined;
  readonly kept?: (step: Step) => unknown;
  readonly value?: unknown;
}

const EDITED_EFFORT = "low";
const EDITED_RESPONSE_ID = "msg_edited";

// The edits a trajectory read from a forked file can meet, each applied to one step.
const EDITS: Readonly<Record<string, EditKind>> = {
  "the step's record removed": {
    edit: (step) => (step.extensions === undefined ? undefined : omit(step, ["extensions"])),
  },
  "an answer removed": {
    edit: (step) =>
      step.actions?.[0] === undefined
        ? undefined
        : withAction(step, 0, (action) => omit(action, ["output", "end_time", "extensions"])),
  },
  "a text block appended": {
    edit: (step) =>
      step.source === "agent"
        ? { ...step, content: [...(step.content ?? []), APPENDED] }
        : undefined,
  },
  "a text part removed": {
    edit: (step) => {
      const content = step.content ?? [];
      const at = content.findIndex((part) => part.type === "text");

      return at === -1 || content.length < 2
        ? undefined
        : { ...step, content: content.filter((_part, index) => index !== at) };
    },
  },
  "the recorded effort changed": {
    edit: (step) =>
      step.source === "agent" && recordOf(step) !== undefined
        ? (setInUnsafe(
            step,
            [
              "extensions",
              VERBATIM_EXTENSION_NAMESPACE,
              "record",
              "entries",
              0,
              "row",
              "perTurnEffort",
            ],
            EDITED_EFFORT,
          ) as Step)
        : undefined,
    kept: (step) => recordOf(step)?.entries[0]?.row.perTurnEffort,
    value: EDITED_EFFORT,
  },
  "the response id changed": {
    edit: (step) =>
      step.source === "agent"
        ? { ...step, metrics: { ...step.metrics, response_id: EDITED_RESPONSE_ID } }
        : undefined,
    kept: (step) => step.metrics?.response_id,
    value: EDITED_RESPONSE_ID,
  },
};

// One edit as the CLI's drop then write runs it: the walk's paths dropped, then the write either refuses by name,
// naming a row, with nothing written, or writes a file that reads back as the conversation the reduced document
// holds, the field the edit set among it where the walk let the edit stand. Nothing in between: no write reads
// back as another conversation in silence (GAPS forked-chain).
async function expectEditHeld(
  document: SessionDocument,
  index: number,
  kind: EditKind,
  changed: Step,
  home: string,
  label: string,
): Promise<void> {
  const edited = withStep(document, index, () => changed);
  const target = placed(home);
  const refusal = refusalOf(harness.name, edited.trajectory, (trajectory) =>
    unsupportedFields(trajectory, WORKSPACE, edited.blobs),
  );
  const reduced = { ...edited, trajectory: withoutFields(edited.trajectory, refusal?.paths ?? []) };
  let written: SessionFiles;
  try {
    written = await writeUnder(reduced, profile(), target);
  } catch (error) {
    expect(error, label).toBeInstanceOf(Error);
    expect((error as Error).message, label).toMatch(
      /row [0-9a-f-]{36} \(line \d+\) is a|cannot write/,
    );
    expect(existsSync(target.home), label).toBe(false);
    return;
  }

  const back = await readSession(written.paths[0] ?? "");
  expect(skeletonOf(back), label).toEqual(skeletonOf(reduced));
  const stepOf = (held: SessionDocument): Step | undefined =>
    held.trajectory.trajectories[0]?.steps[index];
  const given = stepOf(reduced);
  if (kind.kept === undefined || given === undefined || kind.kept(given) !== kind.value) return;

  const held = stepOf(back);
  expect(held === undefined ? undefined : kind.kept(held), label).toEqual(kind.value);
}

// Every edit kind on every step of each forked file holds (expectEditHeld); the count is the cases the file's
// steps admit, so a fixture that stopped admitting edits would show here.
test.each([
  {
    name: "the harness's denied-and-rerun fork",
    lines: undefined,
    cases: 16,
  },
  {
    name: "a fork at a user row with the branch a last-prompt row names selected",
    lines: [...FORK_HEAD, ...FRUIT, ...ANIMAL, lastPrompt(UUIDS[3], "Name a fruit.")],
    cases: 10,
  },
  {
    name: "a parallel call with two result rows off the chain answering one call",
    lines: [
      ...PARALLEL_HEAD,
      resultRow(UUIDS[4], UUIDS[2], "toolu_pa", "first", "2026-03-04T09:00:02.500Z"),
      resultRow(UUIDS[5], UUIDS[2], "toolu_pa", "second", "2026-03-04T09:00:02.000Z"),
      SECOND_RESULT,
      PARALLEL_DONE,
    ],
    cases: 11,
  },
  {
    name: "a fork before a boundary naming the branch written first",
    lines: [
      ...FORK_HEAD,
      ...FRUIT,
      ...ANIMAL,
      lastPrompt(UUIDS[3], "Name a fruit."),
      boundaryRow(UUIDS[6], UUIDS[3]),
      summaryRow(UUIDS[7], UUIDS[6]),
    ],
    cases: 11,
  },
])(
  "every edit of a trajectory read from $name round-trips or refuses by name, never a silent switch",
  async ({ lines, cases }) => {
    const run = async (path: string): Promise<void> => {
      const document = await readSession(path);
      const steps = document.trajectory.trajectories[0]?.steps ?? [];
      await withScratch(async (home) => {
        let count = 0;
        for (const [name, kind] of Object.entries(EDITS)) {
          for (const [index, step] of steps.entries()) {
            const changed = kind.edit(step);
            if (changed === undefined) continue;

            count += 1;
            await expectEditHeld(
              document,
              index,
              kind,
              changed,
              join(home, String(count)),
              `${name} at step ${index}`,
            );
          }
        }
        expect(count).toBe(cases);
      });
    };
    if (lines === undefined) await run(FORKED_SESSION);
    else await withSession(lines, run);
  },
  scaled(30_000),
);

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
      await expect(readSession(path)).rejects.toMatchObject({
        name: "StoreError",
        where: { line: 3 },
        refusal: { rule: "result-after-blocks" },
      });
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
    await expect(readSession(path)).rejects.toMatchObject({
      name: "StoreError",
      where: { line: 5 },
      refusal: { rule: "second-result-row", call: "toolu_a" },
    });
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
    await expect(readSession(path)).rejects.toMatchObject({
      name: "StoreError",
      where: { line: 4 },
      refusal: { rule: "result-two-responses" },
    });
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
    await expect(readSession(path)).rejects.toMatchObject({
      name: "StoreError",
      where: { file: join(subagents, "agent-x.meta.json"), line: 1 },
      refusal: { rule: "not-json" },
    });
  });
});

// A read that fails and a parse that fails are two rules; one catch around both once reported an unreadable file
// as non-JSON.
test("a sidechain meta path that is a directory is refused as unreadable, not as non-JSON", async () => {
  await withSession([row({})], async (path) => {
    const subagents = join(path.replace(".jsonl", ""), "subagents");
    mkdirSync(join(subagents, "agent-x.meta.json"), { recursive: true });
    writeFileSync(
      join(subagents, "agent-x.jsonl"),
      `${row({ isSidechain: true, agentId: "x" })}\n`,
    );
    await expect(readSession(path)).rejects.toMatchObject({
      name: "StoreError",
      where: { file: join(subagents, "agent-x.meta.json"), line: 1 },
      refusal: { rule: "unreadable" },
    });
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

    const { messages, awaited } = composeMessages(main, document.blobs, "system-turns", "all");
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
      const written = await writeChecked(document, profile(), placed(home));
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
      const written = await writeChecked(document, profile(), placed(home));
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
      const control = await writeChecked(document, profile(), placed(join(home, "control")));
      expect(readFileSync(control.paths[0] ?? "", "utf8")).toBe(readFileSync(path, "utf8"));
      const written = await writeChecked(edited, profile(), placed(join(home, "edited")));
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
        const written = await writeChecked(document, profile(), placed(join(home, name)));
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
// notice's own parent): the notice is off the chain the harness resumes, so it rides on the next row's record and
// is no step; a writer that linked through it would rewrite an unchanged session's links.
test("a notice the next row's parent skips rides on that row's record and stays skipped on write", async () => {
  const [first, duration, second] = UUIDS;
  const lines = [
    row({ uuid: first }),
    notice("turn_duration", duration, first, { durationMs: 1200, messageCount: 2, isMeta: true }),
    row({ uuid: second, parentUuid: first, message: { role: "user", content: "again" } }),
  ];
  await withSession(lines, async (path) => {
    const document = await readSession(path);
    const steps = document.trajectory.trajectories[0]?.steps ?? [];
    expect(steps.map((step) => step.source)).toEqual(["user", "user"]);
    expect(recordOf(Arr.getUnsafe(steps, 1))?.entries[0]?.before).toEqual([
      JSON.parse(Arr.getUnsafe(lines, 1)),
    ]);
    await withScratch(async (home) => {
      const written = await writeChecked(document, profile(), placed(home));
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
      const written = await writeChecked(document, profile(), placed(home));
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
      const written = await writeChecked(appended, profile(), placed(home));
      const rows = await rowsOf<StoreRow>(written.paths[0] ?? "");
      expect(rows.map((kept) => kept.timestamp)).toEqual([at(0), at(1), at(2), at(3), at(3)]);
    });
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
// read as a texted notice and send that text as the user's, so the schema holds the distinction it states.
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
      const written = await writeChecked(document, profile(), placed(home));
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
      (await readSession(path)).trajectory.trajectories[0]?.steps.map((step) => step.content),
    );

  expect(await contentOf(escaped)).toEqual([[{ type: "text", text }]]);
  expect(await contentOf(separated)).toEqual([[{ type: "text", text }]]);
});

// A notice the store's next row skipped rides off the chain; a prefix cut before it (a normal edit) takes the row
// it hung from, and it keeps that link, naming no row of the file, so the next row is the root and the notice stays
// off the chain on the read back (GAPS forked-chain). A notice opening the file hangs from nothing and is the
// chain's own root, which a fresh step after it hangs from.
test("a skipped notice left first by a prefix cut keeps its link and stays off the chain; a notice opening the file is the row a fresh step hangs from", async () => {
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
      const written = await writeChecked(trimmed, profile(), placed(home));
      const rows = await rowsOf<StoreRow>(written.paths[0] ?? "");
      expect(rows.map((kept) => [kept.type, kept.parentUuid])).toEqual([
        ["system", first],
        ["user", null],
      ]);
      const back = await readSession(written.paths[0] ?? "");
      expect(back.trajectory.trajectories[0]?.steps.map((step) => step.source)).toEqual(["user"]);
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
      const written = await writeChecked(appended, profile(), placed(home));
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
    : await Array.fromAsync((await import(${JSON.stringify(resolve(import.meta.dir, "../../../../src/harnesses/claude-code/store/rows.ts"))})).readRows(file));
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
