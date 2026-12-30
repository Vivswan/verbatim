// The store boundary: a session another Claude Code wrote reads and keeps that version, while an unknown row kind,
// a row out of shape, a result for no call, and a bad rendered list are each refused by name with the row's version
// beside the plug-in's, and the one session in a home is found with or without its id. A boundary that let one of
// these through would surface as a wrong document far from its cause; one that refused by version alone turned
// away every real session written before or after the pin.
import { expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { verbatimExtension } from "../../../../src/atif/document/records.ts";
import { harness } from "../../../../src/harnesses/claude-code/harness/harness.ts";
import { STORE_VERSION } from "../../../../src/harnesses/claude-code/harness/records.ts";
import {
  files,
  locate,
  projectSlug,
} from "../../../../src/harnesses/claude-code/session/locate.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { unsupportedFields } from "../../../../src/harnesses/claude-code/session/unsupported.ts";
import { versionNotice } from "../../../../src/harnesses/contract/records.ts";
import {
  FULL_HOME,
  FULL_SESSION,
  SESSION_ID,
  WORKSPACE,
  withScratch,
} from "../harness/fixtures.ts";

const OTHER_ID = "33333333-3333-4333-8333-333333333333";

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

async function withSession(lines: readonly string[], body: (path: string) => void): Promise<void> {
  await withScratch((home) => {
    const dir = join(home, "projects", projectSlug("/home/example/project"));
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${OTHER_ID}.jsonl`);
    writeFileSync(path, `${lines.join("\n")}\n`);
    body(path);
  });
}

// A version stamp is not a shape: the rows of another version are held to the one row shape, and the version they
// were written by rides on the trajectory and its mark, where `from` names it against the verified one and the
// writer's walk takes it back as the rows' own.
test("a session written by another version reads, carries that version, is named once, and walks clean", async () => {
  await withSession([row({ version: "2.1.300" })], (path) => {
    const document = readSession(path);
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
  await withSession([row({}), resumed], (path) => {
    const document = readSession(path);

    expect(document.trajectory.trajectories[0]?.trajectory.agent.version).toBe(STORE_VERSION);
    expect(document.writtenBy).toEqual([STORE_VERSION, "2.1.301"]);
    expect(versionNotice(harness, document)).toBe(
      `claude-code session written by 2.1.301; this plug-in is verified at ${STORE_VERSION}`,
    );
  });
});

test("a row whose type is no string still names the version it says it was written by", async () => {
  await withSession([row({}), JSON.stringify({ type: 42, version: "2.1.300" })], (path) => {
    expect(() => readSession(path)).toThrow(
      new RegExp(
        `a line is not an object with a string type; written by ${RegExp.escape("2.1.300")}; this plug-in is verified at ${RegExp.escape(STORE_VERSION)}$`,
      ),
    );
  });
});

test("a row of another version out of shape refuses naming the field, that version, and the verified one", async () => {
  await withSession([row({ version: "2.1.300", message: "hello" })], (path) => {
    expect(() => readSession(path)).toThrow(
      new RegExp(
        `row type user lacks a valid message.*; written by ${RegExp.escape("2.1.300")}; this plug-in is verified at ${RegExp.escape(STORE_VERSION)}$`,
      ),
    );
  });
});

test("an unknown row kind is refused by name, the verified version beside it", async () => {
  await withSession([row({}), JSON.stringify({ type: "mystery", sessionId: OTHER_ID })], (path) => {
    expect(() => readSession(path)).toThrow(
      new RegExp(
        `unknown row type mystery; this plug-in is verified at ${RegExp.escape(STORE_VERSION)}$`,
      ),
    );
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
  await withSession([row({}), result], (path) => {
    expect(() => readSession(path)).toThrow(/unknown call toolu_404/);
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
  await withSession([row({}), attachment], (path) => {
    expect(() => readSession(path)).toThrow(/row type attachment lacks a valid rendered/);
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
  await withSession([row({}), attachment], (path) => {
    expect(() => readSession(path)).toThrow(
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
  await withSession([row({}), blob], (path) => {
    const main = readSession(path).trajectory.trajectories[0];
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
      model: "<synthetic>",
      content: [{ type: "text", text: "No response requested." }],
      stop_reason: "stop_sequence",
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    },
    ...over,
  });
}

test("a response the harness made up, which carries no apiBlockIndex, reads as one agent step", async () => {
  await withSession([row({}), response({})], (path) => {
    const [main] = readSession(path).trajectory.trajectories;
    expect(main?.steps.map((step) => step.source)).toEqual(["user", "agent"]);
    expect(main?.steps[1]).toMatchObject({
      model: { name: "<synthetic>" },
      content: [{ type: "text", text: "No response requested." }],
    });
  });
});

test("two rows of one response for the same block are refused with the response named", async () => {
  const second = response({
    uuid: "00000000-0000-4000-8000-000000000003",
    parentUuid: "00000000-0000-4000-8000-000000000002",
    apiBlockIndex: 0,
  });
  await withSession([row({}), response({ apiBlockIndex: 0 }), second], (path) => {
    expect(() => readSession(path)).toThrow(/response msg_s1 has two rows for block 0/);
  });
});

test("a second result row for one call is refused at that row", async () => {
  const call = response({
    message: {
      id: "msg_c1",
      type: "message",
      role: "assistant",
      model: "example-model",
      content: [
        {
          type: "tool_use",
          id: "toolu_dup",
          name: "Read",
          input: { file_path: "/home/example/project/notes.txt" },
        },
      ],
      stop_reason: "tool_use",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
    apiBlockIndex: 0,
  });
  const result = (uuid: string, parentUuid: string) =>
    row({
      uuid,
      parentUuid,
      message: {
        role: "user",
        content: [{ tool_use_id: "toolu_dup", type: "tool_result", content: "x" }],
      },
    });
  const first = result(
    "00000000-0000-4000-8000-000000000003",
    "00000000-0000-4000-8000-000000000002",
  );
  const second = result(
    "00000000-0000-4000-8000-000000000004",
    "00000000-0000-4000-8000-000000000003",
  );
  await withSession([row({}), call, first, second], (path) => {
    expect(() => readSession(path)).toThrow(/:4: a second result for call toolu_dup/);
  });
});

test("a dangling symlink under subagents/ is passed over, not read", async () => {
  await withSession([row({})], (path) => {
    const subagents = join(path.replace(".jsonl", ""), "subagents");
    mkdirSync(subagents, { recursive: true });
    symlinkSync(join(subagents, "missing-target"), join(subagents, "ghost"));
    expect(readSession(path).trajectory.trajectories).toHaveLength(1);
  });
});

test("a sidechain meta file that is not JSON is refused with its path", async () => {
  await withSession([row({})], (path) => {
    const subagents = join(path.replace(".jsonl", ""), "subagents");
    mkdirSync(subagents, { recursive: true });
    writeFileSync(
      join(subagents, "agent-x.jsonl"),
      `${row({ isSidechain: true, agentId: "x" })}\n`,
    );
    writeFileSync(join(subagents, "agent-x.meta.json"), "{not json");
    expect(() => readSession(path)).toThrow(/agent-x\.meta\.json:1: not JSON/);
  });
});
