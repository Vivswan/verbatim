// Each OpenCode row kind to its ATIF shape: a user message with an attachment, an assistant message with text
// and tool parts, a failed tool, an edit's patch, a compaction, the idle rows and the agent switch among them, a
// child session, and the token sums made inclusive. A field dropped or moved here would be lost silently by `from` and never put back by `to`.
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempDisposableSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { hash } from "@opencode/core/instructions/index";
import { omit } from "es-toolkit";
import { outputFileSync } from "fs-extra/esm";
import type { Blobs } from "../../../../src/atif/document/blobs.ts";
import {
  type AtifTrajectory,
  type Step,
  verbatimExtension,
} from "../../../../src/atif/document/records.ts";
import { parseAtifV2 } from "../../../../src/atif/v2/read.ts";
import { DATA_DIR } from "../../../../src/harnesses/opencode/harness/records.ts";
import { lay, pick } from "../../../../src/harnesses/opencode/session/locate.ts";
import { instructionEpoch, readSession } from "../../../../src/harnesses/opencode/session/read.ts";
import { databasePath } from "../../../../src/harnesses/opencode/session/util.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { atifText } from "../../../helpers/atif/text.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { cutLog, WHOLE_LOG } from "../harness/foreign.ts";
import {
  A1,
  buildStore,
  EPOCH_DATE,
  fixture,
  fixtureDocument,
  instructionEpochRows,
  NEXT_DATE,
  noticeRow,
  type RowsFixture,
  readStore,
  type SchemaFixture,
  withRows,
} from "../harness/store.ts";

// Every test builds the fixture store and reads it, the first five through readFixture, so the file runs under the store cap.
setDefaultTimeout(STORE_CAP);

const ROOT = "ses_example000000000000000000root";
const CHILD = "ses_example00000000000000000child";
const SIBLING = "ses_example00000000000000000above";
const NIECE = "ses_example00000000000000000niece";
const TWIN_A = "ses_example00000000000000000twina";
const TWIN_B = "ses_example00000000000000000twinb";

async function readFixture(): Promise<{ document: AtifTrajectory; blobs: Blobs; home: string }> {
  const scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-read-"));
  try {
    buildStore(
      scratch.path,
      fixture<SchemaFixture>("schema.json"),
      fixture<RowsFixture>("session.json"),
    );
    const { trajectory, blobs } = await readStore(scratch.path);

    return { document: trajectory, blobs, home: scratch.path };
  } catch (error) {
    scratch[Symbol.dispose]();
    throw error;
  }
}

function record(owner: Parameters<typeof verbatimExtension>[1]): Record<string, unknown> {
  return verbatimExtension("step", owner)?.record ?? {};
}

function steps(document: AtifTrajectory, id: string): readonly Step[] {
  const entry = document.trajectories.find((candidate) => candidate.trajectory_id === id);
  if (entry === undefined) throw new Error(`no trajectory ${id}`);

  return entry.steps;
}

test("the document validates and carries the root and the child as sibling trajectories", async () => {
  const { document, home } = await readFixture();
  try {
    expect(parseAtifV2(atifText(document)).warnings).toEqual([]);
    expect(document.sessions.map((session) => session.session_id)).toEqual([ROOT]);
    expect(document.trajectories.map((entry) => entry.trajectory_id)).toEqual([ROOT, CHILD]);
    const child = document.trajectories[1]?.trajectory;
    expect(child?.parent_trajectory_id).toBe(ROOT);
    expect(child?.title).toBe("explore the notes");
    const root = document.trajectories[0]?.trajectory;
    expect(root?.agent).toEqual({
      name: "opencode",
      version: "2.7.0",
      model: { name: "example-model", provider: "anthropic" },
    });
    expect(root?.environments).toEqual([{ cwd: "/home/example/project" }]);
    expect(verbatimExtension("trajectory", root ?? {})?.harness).toEqual({
      name: "opencode",
      version: "2.7.0",
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// The sessions under a root come out of one recursive query as the root, then each depth in (time_created, id)
// order, whatever order the rows were inserted in: a grandchild created before an aunt still follows every child,
// and cousins take their places by creation, not by their parents' places.
test("a three-level tree reads as the root, then each depth by creation with the id as the tie-break, whatever the rows' insertion order", async () => {
  const rows = fixture<RowsFixture>("session.json");
  const [rootRow, childRow] = rows.session_v2 ?? [];
  if (rootRow === undefined || childRow === undefined) {
    throw new Error("the fixture has no child session");
  }
  const session = (id: string, parent_id: string, time_created: number) => ({
    ...childRow,
    id,
    parent_id,
    time_created,
    time_updated: time_created,
  });
  // The first child's sibling sorts before it by id and after it by creation, and the niece under that sibling is
  // created before either; the twins under the first child share an instant and are inserted against their id order.
  const sibling = session(SIBLING, ROOT, 1736935213000);
  const niece = session(NIECE, SIBLING, 1736935211000);
  const twinA = session(TWIN_A, CHILD, 1736935214000);
  const twinB = session(TWIN_B, CHILD, 1736935214000);
  const { trajectory } = await fixtureDocument({
    ...rows,
    session_v2: [rootRow, childRow, twinB, sibling, niece, twinA],
  });

  expect(
    trajectory.trajectories.map((entry) => [
      entry.trajectory_id,
      entry.trajectory.parent_trajectory_id,
    ]),
  ).toEqual([
    [ROOT, undefined],
    [CHILD, ROOT],
    [SIBLING, ROOT],
    [NIECE, SIBLING],
    [TWIN_A, CHILD],
    [TWIN_B, CHILD],
  ]);
});

// 2.7.0 stores an agent-switched row on a resume under another agent (`--agent`), before the turn's prompt, and
// replays it to the model as nothing: it is a turn row like the idle row, kept whole with its kind.
test("messages become steps in sequence order with the idle rows and an agent switch on the step before them", async () => {
  const { document, home } = await readFixture();
  try {
    const kinds = steps(document, ROOT).map(
      (step) => `${step.source}${step.compaction === undefined ? "" : ":compaction"}`,
    );
    expect(kinds).toEqual([
      "user",
      "agent",
      "agent",
      "agent",
      "user",
      "agent",
      "user",
      "system:compaction",
      "system:compaction",
      "agent",
    ]);
    const idles = steps(document, ROOT).map((step) => record(step).idle);
    expect(idles.map((idle) => (Array.isArray(idle) ? idle.length : 0))).toEqual([
      0, 0, 0, 2, 0, 1, 0, 0, 0, 1,
    ]);
    expect((idles[3] as Record<string, unknown>[])[0]).toMatchObject({
      id: "msg_example0000000000000000i1",
      seq: 28,
      outcome: "succeeded",
    });
    expect((idles[3] as Record<string, unknown>[])[1]).toEqual({
      id: "msg_example0000000000000000g1",
      seq: 30,
      time_created: 1736935219900,
      time_updated: 1736935219900,
      type: "agent-switched",
      time: { created: 1736935219900 },
      agent: "build",
      previous: "plan",
    });
    expect(steps(document, ROOT).map((step) => step.agent_name)).toEqual([
      undefined,
      "plan",
      "plan",
      "plan",
      undefined,
      "build",
      undefined,
      undefined,
      undefined,
      "build",
    ]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("an assistant message keeps its text, its tool calls as actions, and inclusive token counts", async () => {
  const { document, home } = await readFixture();
  try {
    const first = steps(document, ROOT)[1];
    expect(first?.agent_name).toBe("plan");
    expect(first?.stop_reason).toBe("tools");
    expect(first?.model).toEqual({ name: "example-model", provider: "anthropic" });
    expect(first?.metrics).toEqual({
      input_tokens: 1200,
      output_tokens: 20,
      cache_read_tokens: 100,
      cache_write_tokens: 100,
    });
    expect(first?.start_time).toBe("2025-01-15T10:00:02.000Z");
    expect(first?.end_time).toBe("2025-01-15T10:00:03.000Z");
    expect(first?.content?.map((part) => part.type)).toEqual(["text", "action"]);
    const action = first?.actions?.[0];
    expect(action).toMatchObject({
      action_id: "call_read_1",
      name: "read",
      arguments: { path: "/home/example/project/notes.txt" },
      output: [
        { type: "text", text: "Read file /home/example/project/notes.txt, lines 1-1\n1: teh note" },
      ],
      start_time: "2025-01-15T10:00:02.500Z",
      end_time: "2025-01-15T10:00:03.000Z",
    });
    expect(record(first ?? {})).toMatchObject({
      id: "msg_example0000000000000000a1",
      seq: 6,
      rawFinish: "tool_use",
      model: { variant: "default" },
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a failed tool is an errored action and an edit's patch stays under the action's record", async () => {
  const { document, home } = await readFixture();
  try {
    const second = steps(document, ROOT)[2];
    const [edit, missing] = second?.actions ?? [];
    expect(missing).toMatchObject({
      action_id: "call_read_2",
      errored: true,
      error: {
        code: "tool.execution",
        message: "File not found: /home/example/project/missing.txt",
      },
    });
    expect(missing?.output).toBeUndefined();
    const state = verbatimExtension("action", edit ?? {})?.record.state as Record<string, unknown>;
    const metadata = state.metadata as Record<string, unknown>;
    expect((metadata.files as Record<string, unknown>[])[0]?.patch).toContain(
      "-teh note\n+the note",
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a user attachment is an image part whose bytes travel as a blob by digest, and a compaction is a system step with its error code", async () => {
  const { document, blobs, home } = await readFixture();
  try {
    const withImage = steps(document, ROOT)[4];
    expect(withImage?.content?.[0]).toEqual({ type: "text", text: "What is in this picture?" });
    const image = withImage?.content?.[1];
    expect(image).toMatchObject({
      type: "image",
      source: { media_type: "image/png", filename: "dot.png", size_bytes: 69 },
    });
    const digest = image?.type === "image" ? image.source.digest : undefined;
    expect(digest).toStartWith("urn:sha256:");
    expect(blobs.size).toBe(1);
    const bytes = blobs.get(digest ?? "urn:sha256:") ?? new Uint8Array();
    expect(Buffer.from(bytes).toString("base64")).toStartWith("iVBORw0KGgo");
    const failed = steps(document, ROOT)[7];
    expect(failed?.source).toBe("system");
    expect(failed?.compaction).toEqual({ trigger: "auto" });
    expect(failed?.error).toEqual({
      code: "compaction.failed",
      message: "Compaction summary did not match the required template",
    });
    expect(record(failed ?? {})).toMatchObject({ status: "failed" });
    const compaction = steps(document, ROOT)[8];
    expect(compaction?.source).toBe("system");
    expect(compaction?.compaction?.trigger).toBe("auto");
    expect(compaction?.compaction?.summary).toContain("## Objective");
    expect(compaction?.error).toBeUndefined();
    expect(record(compaction ?? {})).toMatchObject({
      status: "completed",
      metadata: { keepID: "msg_example0000000000000000u3" },
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a message type this plug-in has no step for is refused by name", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-read-unknown-"));

  const rows = fixture<RowsFixture>("session.json");
  const shell = {
    id: "msg_example00000000000000shell",
    session_id: ROOT,
    type: "shell",
    seq: 60,
    time_created: 1736935231000,
    time_updated: 1736935231000,
    data: { time: { created: 1736935231000 }, command: "ls" },
  };
  buildStore(home.path, fixture<SchemaFixture>("schema.json"), {
    ...rows,
    session_message: [...(rows.session_message ?? []), shell],
  });
  await expect(readStore(home.path)).rejects.toThrow(
    'type "shell", which this plug-in has no step for',
  );
});

// 2.7.0 stores a `system` row before a turn whose instruction sources changed since the last one
// (session/instruction-state.ts commit, session/projector.ts): the day it re-reads before every turn has passed the
// zone's midnight, an agent's text changed. It replays as a system message of its text, so it is a turn row like the
// switch rows, kept whole with its kind on the step before it.
test("a system row, the notice of an instruction source that changed, is kept with its kind on the step before it", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-read-notice-"));

  const rows = fixture<RowsFixture>("session.json");
  buildStore(home.path, fixture<SchemaFixture>("schema.json"), {
    ...rows,
    session_message: [...(rows.session_message ?? []), noticeRow(ROOT, 52)],
  });
  const document = await readStore(home.path);
  const idle = steps(document.trajectory, ROOT)
    .map((step) => record(step).idle)
    .at(-1) as Record<string, unknown>[];
  expect(idle.map((row) => row.type ?? "idle")).toEqual(["idle", "system"]);
  expect(idle[1]).toEqual({
    id: "msg_example00000000000000n052",
    seq: 52,
    time_created: 1736935252000,
    time_updated: 1736935252000,
    type: "system",
    time: { created: 1736935252000 },
    text: `Today's date is now: ${NEXT_DATE}`,
    description: "Instructions updated: core/date",
    metadata: {
      notice: "instructions",
      instructionSources: ["core/date"],
      instructionDelta: { "core/date": hash(NEXT_DATE) },
    },
  });
});

// The system prompt's instruction sections render the values the session's epoch started with, not the turn's own
// reading (instruction-state.ts initial), so the derive reads the epoch from the store in the placement it derives
// for; a session the harness has not prompted has no row, a written session none either, and a home with no store
// none.
test("the instruction epoch is read from the store by session id, its values parsed and the blobs they name beside them; a session or home without one reads none", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-read-epoch-"));

  expect(instructionEpoch(home.path, ROOT)).toBeUndefined();
  buildStore(home.path, fixture<SchemaFixture>("schema.json"), {
    ...fixture<RowsFixture>("session.json"),
    ...instructionEpochRows(ROOT),
  });
  const hashed = hash(EPOCH_DATE);
  expect(instructionEpoch(home.path, ROOT)).toEqual({
    start: 1,
    initial: { "core/date": hashed },
    current: { "core/date": hashed },
    blobs: { [hashed]: EPOCH_DATE },
  });
  expect(instructionEpoch(home.path, "ses_example00000000000000000child")).toBeUndefined();
});

// A state naming a blob the store lacks is one the harness itself cannot render (instruction-state.ts loadBlobs
// dies on it), so the read refuses by the hash rather than answering an epoch without its values.
test("an instruction epoch naming a blob the store lacks is refused by the hash", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-read-epoch-blob-"));

  const { instruction_state: state = [] } = instructionEpochRows(ROOT);
  buildStore(home.path, fixture<SchemaFixture>("schema.json"), {
    ...fixture<RowsFixture>("session.json"),
    instruction_state: state,
  });
  expect(() => instructionEpoch(home.path, ROOT)).toThrow(
    `the instruction epoch of ${ROOT} names a blob the store lacks: ${hash(EPOCH_DATE)}`,
  );
});

// A session row's model column is null for a session the harness creates through `run` (GAPS `model-column`); the
// harness resumes such a session on the agent's preferred model where one is available, else on its newest assistant
// message's (runner/model.ts, store.ts lastModel), so the reader names that message's model, provider included, on
// the agent, and the launch and the derive run under the entry the store would resume under with no agent preferring
// another. The responses run under two models here, so the newest row's is told from an earlier one's.
test("a session row with no model reads the newest assistant message's model and provider as the agent's", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-read-null-model-"));

  const rows = fixture<RowsFixture>("session.json");
  const sessions = (rows.session_v2 ?? []).map((row) =>
    row.id === ROOT ? { ...row, model: null } : row,
  );
  const responses = (rows.session_message ?? []).filter(
    (row) => row.session_id === ROOT && row.type === "assistant",
  );
  const last = responses[responses.length - 1];
  if (last === undefined) throw new Error("the fixture holds no response under the root");

  const messages = (rows.session_message ?? []).map((row) => {
    if (row.id !== last.id) return row;

    const data = row.data as JsonObject;

    return {
      ...row,
      data: { ...data, model: { ...(data.model as JsonObject), id: "example-model-2" } },
    };
  });
  buildStore(home.path, fixture<SchemaFixture>("schema.json"), {
    ...rows,
    session_v2: sessions,
    session_message: messages,
  });
  const document = await readStore(home.path);
  const main = document.trajectory.trajectories.find((entry) => entry.trajectory_id === ROOT);
  const models = (main?.steps ?? []).flatMap((step) =>
    step.source === "agent" && step.model !== undefined ? [step.model] : [],
  );

  expect(models.length).toBeGreaterThan(1);
  expect(models.at(-1)).toEqual({ name: "example-model-2", provider: "anthropic" });
  expect(models.at(0)).toEqual({ name: "example-model", provider: "anthropic" });
  expect(main?.trajectory.agent.model).toEqual({ name: "example-model-2", provider: "anthropic" });
  expect(
    verbatimExtension("trajectory", main?.trajectory ?? { agent: { name: "" } })?.record,
  ).not.toHaveProperty("model");
});

test("a call result item of a kind this plug-in has no part for is refused by name", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-read-result-kind-"));

  const rows = fixture<RowsFixture>("session.json");
  const parts = (rows.session_part ?? []).map((row) =>
    row.call_id === "call_read_1"
      ? {
          ...row,
          data: {
            ...(row.data as Record<string, unknown>),
            state: {
              status: "completed",
              input: { path: "/home/example/project/notes.txt" },
              content: [{ type: "file", mime: "image/png", uri: "file:///home/example/dot.png" }],
            },
          },
        }
      : row,
  );
  buildStore(home.path, fixture<SchemaFixture>("schema.json"), { ...rows, session_part: parts });
  await expect(readStore(home.path)).rejects.toThrow(
    'call call_read_1 holds a result item of type "file", which this plug-in has no part for',
  );
});

// 2.7.0 has a message's tokens and cost each optional, and an attachment's name: a row still streaming, or
// interrupted, carries no usage, one may carry a cost alone, and a file no name; the reader gives back what the
// row has and nothing of its own.
test("an assistant row without usage reads back without metrics, one with a cost alone as that cost, and an attachment without a name without a filename", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-read-optional-"));

  const rows = fixture<RowsFixture>("session.json");
  const messages = (rows.session_message ?? []).map((row) => {
    const data = row.data as Record<string, unknown>;
    if (row.id === "msg_example0000000000000000a1") {
      const rest = omit(data, ["tokens", "cost"]);

      return { ...row, data: rest };
    }
    if (row.id === "msg_example0000000000000000a2") {
      const rest = omit(data, ["tokens"]);

      return { ...row, data: { ...rest, cost: 0.25 } };
    }
    if (row.id === "msg_example0000000000000000u2") {
      const files = (data.files as Record<string, unknown>[]).map((file) => omit(file, ["name"]));

      return { ...row, data: { ...data, files } };
    }

    return row;
  });
  buildStore(home.path, fixture<SchemaFixture>("schema.json"), {
    ...rows,
    session_message: messages,
  });
  const { trajectory } = await readStore(home.path);
  const first = steps(trajectory, ROOT)[1];
  expect(first?.metrics).toBeUndefined();
  expect(steps(trajectory, ROOT)[2]?.metrics).toEqual({ cost_usd: 0.25 });
  const image = steps(trajectory, ROOT)[4]?.content?.[1];
  expect(image?.type).toBe("image");
  expect(image?.type === "image" ? Object.keys(image.source) : []).toEqual([
    "digest",
    "media_type",
    "size_bytes",
  ]);
});

// 2.7.0 holds a streaming call's input as the text received so far, where ATIF's arguments are an object: the
// text stays under the record with the tool's name, and the action carries no arguments; a message with no tool
// parts has no calls, not an empty list of them.
test("a streaming call reads back without arguments, its input text and tool name under the record, and a message without tool parts without a list of calls", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-read-streaming-"));

  const rows = fixture<RowsFixture>("session.json");
  const parts = (rows.session_part ?? []).map((row) => {
    const data = row.data as Record<string, unknown>;
    if (row.call_id !== "call_read_1") return row;

    return { ...row, data: { ...data, state: { status: "streaming", input: '{"pa' } } };
  });
  buildStore(home.path, fixture<SchemaFixture>("schema.json"), { ...rows, session_part: parts });
  const { trajectory } = await readStore(home.path);
  const all = steps(trajectory, ROOT);
  const action = all[1]?.actions?.[0];
  expect(action?.action_id).toBe("call_read_1");
  expect("arguments" in (action ?? {})).toBe(false);
  expect(verbatimExtension("action", action ?? {})?.record).toMatchObject({
    name: "read",
    state: { status: "streaming", input: '{"pa' },
  });
  const textOnly = all.filter(
    (step) => step.source === "agent" && !step.content?.some((part) => part.type === "action"),
  );
  expect(textOnly.length).toBeGreaterThan(0);
  expect(textOnly.every((step) => !("actions" in step))).toBe(true);
});

// 2.7.0 has a user row's files list, an attachment's description and mention, and a text part's native replay data
// optional: a row without files is a text alone and keeps no list under its record, an attachment's own keys and a
// text part's ride under the record, so the writer can put them back.
test("a user row without files reads as its text alone, and an attachment's description and mention and a text part's native data ride under the record", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-read-own-keys-"));

  const rows = fixture<RowsFixture>("session.json");
  const messages = (rows.session_message ?? []).map((row) => {
    const data = row.data as Record<string, unknown>;
    if (row.id === "msg_example0000000000000000u1") {
      const rest = omit(data, ["files"]);

      return { ...row, data: rest };
    }
    if (row.id === "msg_example0000000000000000u2") {
      const files = (data.files as Record<string, unknown>[]).map((file) => ({
        ...file,
        description: "a dot",
        mention: { start: 0, end: 8, text: "@dot.png" },
      }));

      return { ...row, data: { ...data, files } };
    }

    return row;
  });
  const parts = (rows.session_part ?? []).map((row) =>
    row.message_id === "msg_example0000000000000000a1" && row.ordinal === 0
      ? {
          ...row,
          data: { ...(row.data as Record<string, unknown>), native: { signature: "abc" } },
        }
      : row,
  );
  buildStore(home.path, fixture<SchemaFixture>("schema.json"), {
    ...rows,
    session_message: messages,
    session_part: parts,
  });
  const { trajectory } = await readStore(home.path);
  const all = steps(trajectory, ROOT);
  expect(all[0]?.content).toEqual([{ type: "text", text: "Read notes.txt and fix the typo." }]);
  expect("files" in record(all[0] ?? {})).toBe(false);
  const [file] = record(all[4] ?? {}).files as JsonObject[];
  expect(file).toEqual({
    data: expect.stringMatching(/^urn:sha256:[0-9a-f]{64}$/),
    mime: "image/png",
    source: { type: "inline" },
    name: "dot.png",
    description: "a dot",
    mention: { start: 0, end: 8, text: "@dot.png" },
  });
  // The entry keeps the row's key order, the digest in the bytes' place, so the writer puts it back as it was.
  expect(Object.keys(file ?? {})).toEqual([
    "data",
    "mime",
    "source",
    "name",
    "description",
    "mention",
  ]);
  const text = all[1]?.content?.[0];
  expect(text?.type).toBe("text");
  expect(verbatimExtension("part", text ?? {})?.record).toMatchObject({
    native: { signature: "abc" },
  });
});

// 2.7.0 writes a message's items into the row's own `content` when part rows are off, and keeps such rows from
// older stores: they read as the parts the rows would be, each record marking the item's index in place of a
// row ordinal; a call with an empty input has no arguments, a message with no parts no content, and a session's
// usage columns ride under its record as read (a fork's start at zero while its messages carry usage).
test("inline message content reads as parts, an empty input as no arguments, no parts as no content, and the session's usage columns ride under the record", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-read-inline-"));

  const rows = fixture<RowsFixture>("session.json");
  const a1 = "msg_example0000000000000000a1";
  const a3 = "msg_example0000000000000000a3";
  const inline = (rows.session_part ?? [])
    .filter((row) => row.message_id === a1)
    .map((row) => row.data as JsonObject);
  const messages = (rows.session_message ?? []).map((row) =>
    row.id === a1 ? { ...row, data: { ...(row.data as JsonObject), content: inline } } : row,
  );
  const parts = (rows.session_part ?? [])
    .filter((row) => row.message_id !== a1 && row.message_id !== a3)
    .map((row) => {
      const data = row.data as JsonObject;
      if (row.call_id !== "call_edit_1") return row;

      return { ...row, data: { ...data, state: { ...(data.state as JsonObject), input: {} } } };
    });
  const sessions = (rows.session_v2 ?? []).map((row) =>
    row.id === CHILD
      ? {
          ...row,
          cost: 0,
          tokens_input: 0,
          tokens_output: 0,
          tokens_reasoning: 0,
          tokens_cache_read: 0,
          tokens_cache_write: 0,
        }
      : row,
  );
  buildStore(home.path, fixture<SchemaFixture>("schema.json"), {
    ...rows,
    session_v2: sessions,
    session_message: messages,
    session_part: parts,
  });
  const { trajectory } = await readStore(home.path);
  const all = steps(trajectory, ROOT);
  const first = all[1];
  expect(first?.content?.map((part) => part.type)).toEqual(["text", "action"]);
  expect(first?.actions?.map((action) => action.action_id)).toEqual(["call_read_1"]);
  expect(verbatimExtension("step", first ?? {})?.record.parts).toBe(2);
  expect(record(first?.content?.[0] ?? {}).inline).toBe(0);
  expect(record(first?.actions?.[0] ?? {}).inline).toBe(1);
  const edit = all[2]?.actions?.find((action) => action.action_id === "call_edit_1");
  expect(edit !== undefined && "arguments" in edit).toBe(false);
  expect(all[3] !== undefined && "content" in all[3]).toBe(false);
  const columns = (id: string): JsonObject => {
    const entry = trajectory.trajectories.find((candidate) => candidate.trajectory_id === id);

    return (verbatimExtension("trajectory", entry?.trajectory ?? { agent: { name: "x" } })
      ?.record ?? {}) as JsonObject;
  };
  expect(columns(CHILD).tokens_input).toBe(0);
  expect(columns(CHILD).cost).toBe(0);
  expect(columns(ROOT).tokens_input).toBe(5380);
});

// A dropped database is the whole store: its WAL sidecars hold a live writer's rows and its blobs/ folder the
// attachments the rows reference by hash, so all of them land in the data directory with it.
test("lay copies a raw database with its sidecars and its blobs folder into the data directory, where pick names the root session and read gives it back", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-lay-"));
  const built = join(scratch.path, "built");
  const database = buildStore(
    built,
    fixture<SchemaFixture>("schema.json"),
    fixture<RowsFixture>("session.json"),
  );
  mkdirSync(join(dirname(database), "blobs"));
  writeFileSync(join(dirname(database), "blobs", "0123"), "bytes");
  writeFileSync(`${database}-wal`, "");
  const home = join(scratch.path, "home");

  await lay(database, home);

  expect(pick(home)).toBe(ROOT);
  expect(existsSync(`${databasePath(home)}-wal`)).toBe(true);
  expect(existsSync(join(dirname(databasePath(home)), "blobs", "0123"))).toBe(true);
  const back = await readSession(home, ROOT);
  expect(back?.trajectory.trajectories.map((entry) => entry.trajectory_id)).toEqual([ROOT, CHILD]);
});

test("lay leaves a regular file named blobs beside the database where it is, since the reader expects a folder", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-lay-stray-"));
  const database = buildStore(
    join(scratch.path, "built"),
    fixture<SchemaFixture>("schema.json"),
    fixture<RowsFixture>("session.json"),
  );
  writeFileSync(join(dirname(database), "blobs"), "not a folder");
  const home = join(scratch.path, "home");

  await lay(database, home);

  expect(pick(home)).toBe(ROOT);
  expect(existsSync(join(dirname(databasePath(home)), "blobs"))).toBe(false);
});

// The rule every harness shares: a response with calls stopped to call tools, whatever word its row holds, so a
// row whose finish says stop beside its tool parts reads as `tools`, as the row saying tool-calls does.
test("an assistant row whose finish says stop beside its tool parts reads as tools", async () => {
  const rows = fixture<RowsFixture>("session.json");
  const respelled: RowsFixture = {
    ...rows,
    session_message: (rows.session_message ?? []).map((row) =>
      row.id === A1
        ? { ...row, data: { ...(row.data as JsonObject), finish: "stop", rawFinish: "end_turn" } }
        : row,
    ),
  };
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-read-stop-"));

  buildStore(home.path, fixture<SchemaFixture>("schema.json"), respelled);
  const { trajectory } = await readStore(home.path);
  const first = steps(trajectory, ROOT)[1];

  expect(first?.content?.map((part) => part.type)).toEqual(["text", "action"]);
  expect(first?.stop_reason).toBe("tools");
});

// The harness cuts a result past its limits as the tool returns it and saves the whole text to a file the row's
// metadata names (2.7.0 tool-output.ts truncate, measured in the fence); its cleanup takes that file after seven days.
test("a cut result reads back whole from the file its metadata names, from its namesake under the store's own tool-output folder once that path is gone, and as the cut text once both are", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-read-cut-"));
  const home = join(root.path, "home");
  const elsewhere = join(root.path, "elsewhere", "tool_000000000000aaaaaaaaaaaaaa");
  const beside = join(home, ...DATA_DIR, "tool-output", "tool_000000000000aaaaaaaaaaaaaa");
  const cut = cutLog(elsewhere);
  const rows = withRows(
    (row) => row,
    (row) =>
      row.call_id === "call_read_1"
        ? {
            ...row,
            data: {
              ...(row.data as JsonObject),
              state: {
                status: "completed",
                input: { path: "/home/example/project/notes.txt" },
                content: [{ type: "text", text: cut }],
                metadata: { truncated: true, outputPath: elsewhere },
              },
            },
          }
        : row,
  );
  buildStore(home, fixture<SchemaFixture>("schema.json"), rows);
  // The two files differ, so the order they are read in is pinned: the recorded path first, then its namesake.
  const carried = `${WHOLE_LOG}carried\n`;
  for (const [file, text] of [
    [elsewhere, WHOLE_LOG],
    [beside, carried],
  ] as const) {
    outputFileSync(file, text);
  }

  const outputOf = async (): Promise<string | undefined> => {
    const { trajectory } = await readStore(home);
    const call = steps(trajectory, ROOT)[1]?.actions?.[0];
    expect(call?.output?.map((part) => part.type)).toEqual(["text"]);
    // The row's own text and metadata ride under the record whole, so the writer can put them back as read.
    expect(verbatimExtension("action", call ?? {})?.record.state).toMatchObject({
      content: [{ type: "text", text: cut }],
      metadata: { truncated: true, outputPath: elsewhere },
    });

    return call?.output?.[0]?.type === "text" ? call.output[0].text : undefined;
  };

  expect(await outputOf()).toBe(WHOLE_LOG);
  rmSync(elsewhere);
  expect(await outputOf()).toBe(carried);
  rmSync(beside);
  expect(await outputOf()).toBe(cut);
});
