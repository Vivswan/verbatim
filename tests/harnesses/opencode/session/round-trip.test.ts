// The two round trips the writer owes: a store read and written back is the same rows (the project id as the
// harness resolves it, the cases at the end), and a document written and read back is the same document
// plus verbatim's namespace and the title the harness would otherwise ask a model for; an unfinished state and a
// key the writer did not touch come back as read. A column the writer invents or drops, or a data key it
// reorders, shows up here as a row diff before a resume of the written session would fail. An edit's rows are
// edited-rows.test.ts; what the writer refuses, refusals.test.ts.
import { expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { Hash } from "@opencode/util/hash";
import { omit } from "es-toolkit";
import { outputFileSync } from "fs-extra/esm";
import {
  type Action,
  type ContentPart,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
  verbatimExtension,
} from "../../../../src/atif/document/records.ts";
import { parseAtifV2 } from "../../../../src/atif/v2/read.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import {
  type ProjectRoot,
  resolvedProject,
} from "../../../../src/harnesses/opencode/discovery/discovery.ts";
import {
  DATA_DIR,
  HARNESS_NAME,
  OPENCODE_VERSION,
  SESSION_TITLE,
} from "../../../../src/harnesses/opencode/harness/records.ts";
import { hostProjectId } from "../../../../src/harnesses/opencode/launch/project.ts";
import { files } from "../../../../src/harnesses/opencode/session/locate.ts";
import { projectIdOf } from "../../../../src/harnesses/opencode/session/project.ts";
import { sessionIdOf, write } from "../../../../src/harnesses/opencode/session/write.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import { copySession } from "../../../../src/sandbox/process/home.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { atifText } from "../../../helpers/atif/text.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { CHILD_CAP } from "../../../helpers/host/constants.ts";
import { onPath, pathWith } from "../../../helpers/host/env.ts";
import { git, initRepository } from "../../../helpers/host/git.ts";
import { edited, withoutNamespace } from "../../census/record-contract.ts";
import {
  cutExcerpt,
  cutLog,
  cutWide,
  FRESH,
  FRESH_TRAJECTORY,
  LONG_CALLS,
  LONG_RESULTS,
  LONG_RESULTS_TRAJECTORY,
  WHOLE_LOG,
  WIDE_LINE,
  WORKSPACE,
} from "../harness/foreign.ts";
import { refusalOf, refusedPaths } from "../harness/refusals.ts";
import {
  A1,
  agentSwitchedRow,
  buildStore,
  callRow,
  dataOf,
  editStep,
  expectSameRows,
  fixture,
  instructionEpochRows,
  messageRow,
  noticeRow,
  PROFILE,
  type RowsFixture,
  readStore,
  rewritten,
  type SchemaFixture,
  seedMessage,
  stepWithId,
  TABLES,
  tableRows,
  toolRecord,
  turnRow,
  U2,
  withRows,
  writtenData,
} from "../harness/store.ts";

// Every test builds the fixture store, writes it back, and reads it through git, so the file runs under the child cap.
setDefaultTimeout(CHILD_CAP);

const A2 = "msg_example0000000000000000a2";
const U1 = "msg_example0000000000000000u1";
const U3 = "msg_example0000000000000000u3";
// The id an origin at example.com/octocat/Example resolves to.
const REMOTE_ID = Hash.fast("git-remote:example.com/octocat/Example");
const ROOT = "ses_example000000000000000000root";

test("to(from(s)) writes the fixture rows back byte for byte", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-"));
  const source = join(root.path, "source");
  const target = join(root.path, "target");

  const sourceDb = buildStore(
    source,
    fixture<SchemaFixture>("schema.json"),
    fixture<RowsFixture>("session.json"),
  );
  const document = await readStore(source);
  const files = await write(document, PROFILE, placedAt(target, WORKSPACE));
  expect(files.sessionId).toBe("ses_example000000000000000000root");
  for (const [table, order] of TABLES) {
    expect(tableRows(files.paths[0] ?? "", table, order)).toEqual(
      tableRows(sourceDb, table, order),
    );
  }

  expect(tableRows(files.paths[0] ?? "", "migration", "rowid").map((row) => row.id)).toEqual([
    ...fixture<SchemaFixture>("schema.json").migrations,
  ]);
});

// A notice row (2.7.0 instruction-state.ts commit) rides the step's turn rows and comes back as a row of its kind,
// the sequence row counting it as the store did; the store's instruction epoch is not the document's, so a written
// session holds none and starts one at its next turn (GAPS `instruction-epoch`).
test("a notice row writes back as read, and the written store holds no instruction epoch", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-epoch-"));
  const source = join(root.path, "source");
  const target = join(root.path, "target");

  const rows = fixture<RowsFixture>("session.json");
  const sourceDb = buildStore(source, fixture<SchemaFixture>("schema.json"), {
    ...rows,
    session_message: [...(rows.session_message ?? []), noticeRow(ROOT, 52)],
    event_sequence: (rows.event_sequence ?? []).map((row) =>
      row.aggregate_id === ROOT ? { ...row, seq: 52 } : row,
    ),
    ...instructionEpochRows(ROOT),
  });
  const document = await readStore(source);
  const files = await write(document, PROFILE, placedAt(target, WORKSPACE));
  expectSameRows(sourceDb, files.paths[0] ?? "");
  expect(tableRows(files.paths[0] ?? "", "instruction_state", "session_id")).toEqual([]);
  expect(tableRows(files.paths[0] ?? "", "instruction_blob", "hash")).toEqual([]);
});

// The recorded project id is kept only while the destination holds no project row under it for another
// directory: a store where that id names a clone's worktree gets a project row for the workspace under a minted id.
test("a destination holding the recorded project id under another worktree gets the workspace's project under a minted id", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-clone-"));
  const source = join(root.path, "source");
  const target = join(root.path, "target");

  buildStore(source, fixture<SchemaFixture>("schema.json"), fixture<RowsFixture>("session.json"));
  const document = await readStore(source);
  const [project] = fixture<RowsFixture>("session.json").project ?? [];
  if (project === undefined) throw new Error("the fixture has no project row");

  buildStore(target, fixture<SchemaFixture>("schema.json"), {
    project: [{ ...project, worktree: "/home/example/clone" }],
  });
  const files = await write(document, PROFILE, placedAt(target, WORKSPACE));
  const projects = tableRows(files.paths[0] ?? "", "project", "worktree");
  expect(projects.map((row) => [row.worktree, row.id])).toEqual([
    ["/home/example/clone", project.id],
    [WORKSPACE, directoryId(WORKSPACE)],
  ]);
  const sessions = tableRows(files.paths[0] ?? "", "session_v2", "id");
  expect(new Set(sessions.map((row) => row.project_id))).toEqual(new Set([directoryId(WORKSPACE)]));
});

test("a document written to an ATIF file and parsed back, the derived fields the file carries included, writes and reads back as itself", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-file-"));
  const source = join(scratch.path, "source");
  const home = join(scratch.path, "home");

  buildStore(source, fixture<SchemaFixture>("schema.json"), fixture<RowsFixture>("session.json"));
  const stored = await readStore(source);
  const [root, ...others] = stored.trajectory.trajectories;
  if (root === undefined) throw new Error("the fixture has no trajectory");

  // The session row's start precedes its first message, as a live session's does; the file's rollups count
  // from it (the session record's too, which the reader leaves to the file), and the writer must derive them
  // the same way.
  const earlier = new Date(Date.parse(root.trajectory.start_time ?? "") - 1000).toISOString();
  const document = {
    ...stored.trajectory,
    trajectories: [{ ...root, trajectory: { ...root.trajectory, start_time: earlier } }, ...others],
  };
  const fromFile = parseAtifV2(atifText(document)).document;
  const [entry] = fromFile.trajectories;
  expect(entry?.trajectory.status).toBeDefined();
  expect(entry?.trajectory.ancestor_trajectory_ids).toBeDefined();
  expect(entry?.trajectory.final_metrics).toBeDefined();

  const files = await write(
    { trajectory: fromFile, blobs: stored.blobs },
    PROFILE,
    placedAt(home, WORKSPACE),
  );
  const back = await readStore(home, files.sessionId);
  expect(withoutNamespace(back.trajectory)).toEqual(withoutNamespace(document));
});

test("from(to(x)) is x plus verbatim's namespace, and the session title the harness would otherwise ask a model for", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-fresh-"));

  const files = await write(FRESH, PROFILE, placedAt(home.path, WORKSPACE));
  const back = await readStore(home.path, files.sessionId);
  const [session] = FRESH_TRAJECTORY.sessions;
  const [entry] = FRESH_TRAJECTORY.trajectories;
  if (session === undefined || entry === undefined) throw new Error("the fresh document is short");

  // A document from elsewhere names its agent model on the session row's column, whatever its newest response
  // names: a null column would let the harness select an agent's own model over it (GAPS `model-column`); only a
  // session read back from the store whose record kept none is written null again (the fixture round trip above).
  const agent = entry.trajectory.agent.model;
  const [row] = tableRows(files.paths[0] ?? "", "session_v2", "id");
  expect(row?.model).toBe(JSON.stringify({ id: agent?.name, providerID: agent?.provider }));
  // The harness's mark alone, with no record retained under it, is a document from elsewhere all the same.
  using marked = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-marked-"));
  const [first, ...rest] = FRESH_TRAJECTORY.trajectories;
  if (first === undefined) throw new Error("the fresh document is short");
  const markedFiles = await write(
    {
      ...FRESH,
      trajectory: {
        ...FRESH_TRAJECTORY,
        trajectories: [
          {
            ...first,
            trajectory: {
              ...first.trajectory,
              extensions: {
                [VERBATIM_EXTENSION_NAMESPACE]: {
                  harness: { name: HARNESS_NAME, version: OPENCODE_VERSION },
                },
              },
            },
          },
          ...rest,
        ],
      },
    },
    PROFILE,
    placedAt(marked.path, WORKSPACE),
  );
  const [markedRow] = tableRows(markedFiles.paths[0] ?? "", "session_v2", "id");
  expect(markedRow?.model).toBe(row?.model);

  // The session record's declared start equals the file's derivation, so the writer passes it, and the reader
  // leaves it to the file: the record comes back with the title the row got and nothing else.
  const declared = omit(session.session, ["start_time"]);
  expect(withoutNamespace(back.trajectory)).toEqual({
    ...FRESH_TRAJECTORY,
    sessions: [{ ...session, session: { ...declared, title: SESSION_TITLE } }],
    trajectories: [{ ...entry, trajectory: { ...entry.trajectory, title: SESSION_TITLE } }],
  });
  expect(back.blobs.size).toBe(0);
  const step = back.trajectory.trajectories[0]?.steps[1];
  expect(step?.extensions?.[VERBATIM_EXTENSION_NAMESPACE]?.record).toMatchObject({ seq: 2 });
  const rows = tableRows(files.paths[0] ?? "", "session_message", "seq");
  expect(rows.map((row) => `${row.type}@${row.seq}`)).toEqual([
    "user@1",
    "assistant@2",
    "assistant@3",
  ]);
  const stored = JSON.parse(String(rows[1]?.data)) as { model: unknown };
  expect(stored).toMatchObject({
    agent: "build",
    finish: "tool-calls",
    rawFinish: "tool_use",
    tokens: { input: 500, output: 8, reasoning: 0, cache: { read: 0, write: 0 } },
  });
  expect(stored.model).toEqual({ id: "example-model", providerID: "anthropic" });
});

// A caller writing ATIF from the spec alone may name no call's place: ATIF appends such a call's marker to the
// content, the writer gives the call its part row there, and the reader gives the marker back there (GAPS
// atif-fields, the filled bullet); a call listed before one a marker names would come back reordered, so it goes.
test("a call no part names takes a part row after the content and reads back with its marker there; listed before a call a marker names, it goes with its marker", async () => {
  const call = (id: string): Action => ({
    action_id: id,
    name: "shell",
    arguments: { command: "printf hi" },
    output: [{ type: "text", text: "hi" }],
    start_time: "2026-02-01T08:00:05.200Z",
    end_time: "2026-02-01T08:00:05.400Z",
  });
  const calls = [call("call_a"), call("call_b")];
  const text: ContentPart = { type: "text", text: "Both." };
  const marker = (id: string): ContentPart => ({ type: "action", action_id: id });
  const appended = (content: ContentPart[]): SessionDocument => {
    const [entry] = FRESH_TRAJECTORY.trajectories;
    if (entry === undefined) throw new Error("the fresh document is short");

    const step: Step = {
      source: "agent",
      agent_name: "build",
      start_time: "2026-02-01T08:00:05.000Z",
      model: { name: "example-model", provider: "anthropic" },
      content,
      actions: calls,
      metrics: { input_tokens: 530, output_tokens: 4 },
      end_time: "2026-02-01T08:00:06.000Z",
      stop_reason: "tools",
    };

    return {
      trajectory: {
        ...FRESH_TRAJECTORY,
        trajectories: [{ ...entry, steps: [...entry.steps, step] }],
      },
      blobs: new Map(),
    };
  };
  for (const content of [[text], [text, marker("call_a")]]) {
    using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-unmarked-"));
    const files = await write(appended(content), PROFILE, placedAt(home.path, WORKSPACE));
    const back = await readStore(home.path, files.sessionId);
    const last = withoutNamespace(back.trajectory).trajectories[0]?.steps.at(-1);
    expect(last?.content).toEqual([text, marker("call_a"), marker("call_b")]);
    expect(last?.actions?.map((action) => action.action_id)).toEqual(["call_a", "call_b"]);
  }
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-reversed-"));
  const error = await refusalOf(appended([text, marker("call_b")]), home.path);
  expect(refusedPaths(error)).toEqual(["steps[3].actions[0]"]);
});

test("a failed call keeps the text it produced beside its error", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-failed-output-"));

  const document = edited(
    FRESH,
    ["trajectories", 0, "steps", 1, "actions"],
    (actions: readonly Action[] | undefined) =>
      (actions ?? []).map((action) => ({
        ...action,
        errored: true,
        error: { code: "tool.execution", message: "exit 1" },
      })),
  );
  const files = await write(document, PROFILE, placedAt(home.path, WORKSPACE));
  const row = tableRows(files.paths[0] ?? "", "session_part", "message_id, ordinal").find(
    (part) => part.call_id === "call_shell_1",
  );
  const data = JSON.parse(String(row?.data)) as { state: Record<string, unknown> };
  expect(data.state).toEqual({
    status: "error",
    input: { command: "printf hi" },
    content: [{ type: "text", text: "hi" }],
    error: { type: "tool.execution", message: "exit 1" },
  });
  const back = await readStore(home.path, files.sessionId);
  const action = back.trajectory.trajectories[0]?.steps[1]?.actions?.[0];
  expect(action?.output).toEqual([{ type: "text", text: "hi" }]);
  expect(action?.error).toEqual({ code: "tool.execution", message: "exit 1" });
});

// 2.7.0 holds a call as streaming, running, completed, or error: a call with neither a result nor an error has
// no state unless the store read it in an unfinished one, which is written back as read; the step's one call
// takes its list with it, since the reader gives no empty list back.
test("a call with neither output nor error is refused with its marker, and one the store read as running is written back running", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-unanswered-"));

  const unanswered = (state?: JsonObject): SessionDocument =>
    edited(
      FRESH,
      ["trajectories", 0, "steps", 1, "actions"],
      (actions: readonly Action[] | undefined) =>
        (actions ?? []).map((action) => {
          const rest = omit(action, ["output", "end_time"]);
          if (state === undefined) return rest;

          return {
            ...rest,
            extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { record: toolRecord(rest, state) } },
          };
        }),
    );
  expect(refusedPaths(await refusalOf(unanswered(), home.path)).toSorted()).toEqual([
    "steps[1].actions",
    "steps[1].content[1]",
  ]);
  expect(existsSync(join(home.path, ".local"))).toBe(false);

  const running = unanswered({
    status: "running",
    input: { command: "printf hi" },
    metadata: {},
  });
  const files = await write(running, PROFILE, placedAt(home.path, WORKSPACE));
  const row = tableRows(files.paths[0] ?? "", "session_part", "message_id, ordinal").find(
    (part) => part.call_id === "call_shell_1",
  );
  const data = JSON.parse(String(row?.data)) as { state: Record<string, unknown> };
  expect(data.state).toEqual({
    status: "running",
    input: { command: "printf hi" },
    metadata: {},
  });
  const back = await readStore(home.path, files.sessionId);
  const action = back.trajectory.trajectories[0]?.steps[1]?.actions?.[0];
  expect(action?.output).toBeUndefined();
  expect(action?.error).toBeUndefined();
  expect(verbatimExtension("action", action ?? {})?.record.state).toMatchObject({
    status: "running",
  });
});

// 2.7.0 holds a streaming call's input as the text received so far: a call read in that state is written back
// with that text under the record, and ATIF's object arguments beside it have no row.
test("a call read while its input streamed is written back streaming with that text, and arguments beside it are refused by their path", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-streaming-"));

  const streaming = (keepArguments: boolean): SessionDocument =>
    edited(
      FRESH,
      ["trajectories", 0, "steps", 1, "actions"],
      (actions: readonly Action[] | undefined) =>
        (actions ?? []).map((action) => {
          const rest = omit(action, ["output", "end_time", "arguments"]);

          return {
            ...rest,
            ...(keepArguments ? { arguments: action.arguments } : {}),
            extensions: {
              [VERBATIM_EXTENSION_NAMESPACE]: {
                record: toolRecord(rest, { status: "streaming", input: '{"comm' }),
              },
            },
          };
        }),
    );
  expect(refusedPaths(await refusalOf(streaming(true), home.path))).toEqual([
    "steps[1].actions[0].arguments",
  ]);
  expect(existsSync(join(home.path, ".local"))).toBe(false);

  const files = await write(streaming(false), PROFILE, placedAt(home.path, WORKSPACE));
  const row = tableRows(files.paths[0] ?? "", "session_part", "message_id, ordinal").find(
    (part) => part.call_id === "call_shell_1",
  );
  const data = JSON.parse(String(row?.data)) as { state: Record<string, unknown> };
  expect(data.state).toEqual({ status: "streaming", input: '{"comm' });
  const back = await readStore(home.path, files.sessionId);
  const action = back.trajectory.trajectories[0]?.steps[1]?.actions?.[0];
  expect(action?.arguments).toBeUndefined();
  expect(verbatimExtension("action", action ?? {})?.record).toMatchObject({
    name: "shell",
    state: { status: "streaming", input: '{"comm' },
  });
});

// A row's tokens and cost are each optional (2.7.0): a row with neither writes back with neither, one with a cost
// and no tokens writes back so, since the record keeps each as read while the step's metrics are what they read as.
test("a row's usage comes back in the shape it had: none for none, a cost without tokens as such", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-usage-"));
  const source = join(root.path, "source");
  const target = join(root.path, "target");

  const rows = fixture<RowsFixture>("session.json");
  const messages = (rows.session_message ?? []).map((row) => {
    const rest = omit(row.data as Record<string, unknown>, ["tokens", "cost"]);
    if (row.id === "msg_example0000000000000000a1") return { ...row, data: rest };
    if (row.id === "msg_example0000000000000000a2")
      return { ...row, data: { ...rest, cost: 0.25 } };

    return row;
  });
  buildStore(source, fixture<SchemaFixture>("schema.json"), {
    ...rows,
    session_message: messages,
  });
  const document = await readStore(source);
  const steps = document.trajectory.trajectories[0]?.steps ?? [];
  expect(steps[1]?.metrics).toBeUndefined();
  expect(steps[2]?.metrics).toEqual({ cost_usd: 0.25 });

  const files = await write(document, PROFILE, placedAt(target, WORKSPACE));
  const written = tableRows(files.paths[0] ?? "", "session_message", "seq");
  const dataOf = (id: string): Record<string, unknown> =>
    JSON.parse(String(written.find((row) => row.id === id)?.data)) as Record<string, unknown>;
  const first = dataOf("msg_example0000000000000000a1");
  expect(["tokens" in first, "cost" in first]).toEqual([false, false]);
  const second = dataOf("msg_example0000000000000000a2");
  expect(["tokens" in second, second.cost]).toEqual([false, 0.25]);
});

// A compaction row read as running holds the summary so far and no usage (2.7.0): it is written back in that
// shape, and a record naming a state the store lacks is refused by its path.
// The rows' bytes are the round-trip law of this store (the first test above), so the keys are pinned in the store's
// order, not compared as values.
test("a running compaction row is written back running without usage, its keys in the store's order, and a state word the store lacks takes the record whole", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-running-compaction-"));
  const source = join(root.path, "source");
  const target = join(root.path, "target");

  const rows = fixture<RowsFixture>("session.json");
  const messages = (rows.session_message ?? []).map((row) => {
    if (row.id !== "msg_example0000000000000000c1") return row;

    const rest = omit(row.data as Record<string, unknown>, ["model", "tokens", "cost"]);

    return { ...row, data: { ...rest, status: "running" } };
  });
  buildStore(source, fixture<SchemaFixture>("schema.json"), {
    ...rows,
    session_message: messages,
  });
  const document = await readStore(source);
  const steps = document.trajectory.trajectories[0]?.steps ?? [];
  const compaction = steps.findIndex(
    (step) => verbatimExtension("step", step)?.record.status === "running",
  );
  expect(steps[compaction]?.metrics).toBeUndefined();
  expect(steps[compaction]?.compaction?.summary).toBeDefined();

  const files = await write(document, PROFILE, placedAt(target, WORKSPACE));
  const written = tableRows(files.paths[0] ?? "", "session_message", "seq");
  const data = JSON.parse(
    String(written.find((row) => row.id === "msg_example0000000000000000c1")?.data),
  ) as Record<string, unknown>;
  expect(Object.keys(data)).toEqual(["metadata", "time", "status", "reason", "summary"]);
  expect(data.status).toBe("running");

  const queued = edited(document, ["trajectories", 0, "steps", compaction], (step: Step) => {
    const payload = step.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {};
    const record = (payload.record ?? {}) as Record<string, unknown>;

    return {
      ...step,
      extensions: {
        [VERBATIM_EXTENSION_NAMESPACE]: { ...payload, record: { ...record, status: "queued" } },
      },
    };
  });
  // A state word the record schema lacks takes the record whole, and the map with it (its one namespace).
  expect(refusedPaths(await refusalOf(queued, join(root.path, "queued")))).toEqual([
    `steps[${compaction}].extensions`,
  ]);
});

// 2.7.0 has these keys optional on a row: a text part's native replay data, a tool part's executed flag, an
// assistant row's finish and rawFinish each on its own, a compaction row's metadata in every state and its model,
// a user row's files list, and an attachment's description and mention. An unchanged row comes back byte for byte,
// each of them present or absent as it was.
test("to(from(s)) keeps every optional row key as read: native, executed, finish and rawFinish apart, compaction metadata and model, files and an attachment's own keys", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-optional-"));
  const source = join(root.path, "source");
  const target = join(root.path, "target");

  const rows = withRows(
    (row) => {
      const data = dataOf(row);
      switch (row.id) {
        case "msg_example0000000000000000u1": {
          const rest = omit(data, ["files"]);

          return { ...row, data: rest };
        }
        case "msg_example0000000000000000u2": {
          const files = (data.files as Record<string, unknown>[]).map((file) => ({
            ...file,
            description: "a dot",
            mention: { start: 0, end: 8, text: "@dot.png" },
          }));

          return { ...row, data: { ...data, files } };
        }
        case "msg_example0000000000000000a1": {
          const rest = omit(data, ["rawFinish"]);

          return { ...row, data: rest };
        }
        case "msg_example0000000000000000a2": {
          const rest = omit(data, ["finish", "rawFinish"]);
          const { cost, tokens, ...before } = rest;

          return { ...row, data: { ...before, rawFinish: "provider-stop", cost, tokens } };
        }
        case "msg_example0000000000000000c0":
          return { ...row, data: { metadata: { origin: "manual" }, ...data } };
        case "msg_example0000000000000000c1": {
          const rest = omit(data, ["model"]);

          return { ...row, data: rest };
        }
        default:
          return row;
      }
    },
    (row) => {
      const data = dataOf(row);
      if (row.message_id === "msg_example0000000000000000a1" && row.ordinal === 0) {
        return { ...row, data: { ...data, native: { signature: "abc" } } };
      }
      if (row.call_id === "call_read_1") {
        const rest = omit(data, ["executed"]);

        return { ...row, data: rest };
      }

      return row;
    },
  );
  const sourceDb = buildStore(source, fixture<SchemaFixture>("schema.json"), rows);
  const document = await readStore(source);
  const files = await write(document, PROFILE, placedAt(target, WORKSPACE));
  for (const [table, order] of TABLES) {
    expect(tableRows(files.paths[0] ?? "", table, order), table).toEqual(
      tableRows(sourceDb, table, order),
    );
  }
});

// A store may hold a row's keys in an order other than the one this writer would pick, at any depth: an unchanged
// row, state, time, model, or attachment comes back in that order, since what equals the stored object is the
// stored object as read.
test("unchanged rows come back with their keys in the store's order at every depth, whatever it was", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-key-order-"));

  const rows = withRows(
    (row) => {
      if (row.id === U2) {
        const data = dataOf(row);
        const files = (data.files as Record<string, unknown>[]).map(
          ({ mime, data: bytes, ...rest }) => ({ mime, data: bytes, ...rest }),
        );

        return { ...row, data: { ...data, files } };
      }
      if (row.id !== A1) return row;

      const { time, agent, model, ...rest } = dataOf(row);
      const { id, providerID } = model as Record<string, unknown>;

      return {
        ...row,
        data: { time, agent, model: { providerID, id }, credentialID: "cred_1", ...rest },
      };
    },
    (row) => {
      const data = dataOf(row);
      if (row.call_id === "call_read_2") {
        const state = data.state as Record<string, unknown>;

        return {
          ...row,
          data: { ...data, state: { ...state, content: [{ type: "text", text: "partial" }] } },
        };
      }
      if (row.call_id === "call_read_1") {
        const { type, id, name, executed, time, ...rest } = data;
        const { created, ran, completed } = time as Record<string, unknown>;

        return {
          ...row,
          data: {
            type,
            id,
            name,
            executed,
            native: { k: 1 },
            ...rest,
            time: { completed, ran, created },
          },
        };
      }

      return row;
    },
  );
  const { source, target } = await rewritten(rows, root.path);
  expectSameRows(source, target);
  const assistant = writtenData(target, "session_message", messageRow(A1));
  expect(Object.keys(assistant)).toEqual([
    "time",
    "agent",
    "model",
    "credentialID",
    "content",
    "finish",
    "rawFinish",
    "cost",
    "tokens",
  ]);
  expect(Object.keys(assistant.model as Record<string, unknown>)).toEqual(["providerID", "id"]);
  const call = writtenData(target, "session_part", callRow("call_read_2"));
  expect(Object.keys(call.state as Record<string, unknown>)).toEqual([
    "status",
    "input",
    "error",
    "content",
  ]);
  const read = writtenData(target, "session_part", callRow("call_read_1"));
  expect(Object.keys(read)).toEqual(["type", "id", "name", "executed", "native", "state", "time"]);
  expect(Object.keys(read.time as Record<string, unknown>)).toEqual([
    "completed",
    "ran",
    "created",
  ]);
  const [file] = writtenData(target, "session_message", messageRow(U2)).files as Record<
    string,
    unknown
  >[];
  expect(Object.keys(file ?? {})).toEqual(["mime", "data", "source", "name"]);
});

// The usage of a message's tokens and cost, as the session row sums them.
interface Usage {
  readonly cost?: number;
  readonly tokens?: {
    readonly input: number;
    readonly output: number;
    readonly reasoning: number;
    readonly cache: { readonly read: number; readonly write: number };
  };
}

// The fixture rows with the usage of the messages `ids` taken off, cost and tokens, and the totals of the session
// row they belong to reduced by it, so the rows stay a store the writer sums back to itself.
function withoutUsage(rows: RowsFixture, ids: readonly string[]): RowsFixture {
  const taken = new Map<string, Required<Usage>["tokens"] & { cost: number }>();
  const messages = (rows.session_message ?? []).map((row) => {
    if (!ids.includes(String(row.id))) return row;

    const { tokens, cost, ...rest } = dataOf(row) as Usage;
    const session = String(row.session_id);
    const sum = taken.get(session) ?? {
      cost: 0,
      input: 0,
      output: 0,
      reasoning: 0,
      cache: { read: 0, write: 0 },
    };
    taken.set(session, {
      cost: sum.cost + (cost ?? 0),
      input: sum.input + (tokens?.input ?? 0),
      output: sum.output + (tokens?.output ?? 0),
      reasoning: sum.reasoning + (tokens?.reasoning ?? 0),
      cache: {
        read: sum.cache.read + (tokens?.cache.read ?? 0),
        write: sum.cache.write + (tokens?.cache.write ?? 0),
      },
    });

    return { ...row, data: rest };
  });
  const sessions = (rows.session_v2 ?? []).map((row) => {
    const sum = taken.get(String(row.id));
    if (sum === undefined) return row;

    return {
      ...row,
      cost: Number(row.cost) - sum.cost,
      tokens_input: Number(row.tokens_input) - sum.input,
      tokens_output: Number(row.tokens_output) - sum.output,
      tokens_reasoning: Number(row.tokens_reasoning) - sum.reasoning,
      tokens_cache_read: Number(row.tokens_cache_read) - sum.cache.read,
      tokens_cache_write: Number(row.tokens_cache_write) - sum.cache.write,
    };
  });

  return { ...rows, session_message: messages, session_v2: sessions };
}

// A response with no usage recorded and none given is the response as read: the keys the store binds to it stand.
test("an unchanged assistant row with no usage keeps its credential, native data, snapshot, and retry", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-no-usage-bound-"));

  const rows = seedMessage(A1, (data) => ({
    ...data,
    credentialID: "cred_1",
    native: { block: "none" },
    snapshot: { start: "snap_1" },
    retry: { attempt: 1, at: 1, error: { type: "x", message: "m" } },
  }))(withoutUsage(fixture<RowsFixture>("session.json"), [A1]));
  const { source, target } = await rewritten(rows, root.path);
  expectSameRows(source, target);
  expect(Object.keys(writtenData(target, "session_message", messageRow(A1)))).toEqual(
    expect.arrayContaining(["credentialID", "native", "snapshot", "retry"]),
  );
});

// 2.7.0 admits a uri source beside inline bytes (prompt.ts): the source comes back as read, whatever its type.
test("an attachment's uri source comes back as read beside its inline bytes", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-uri-source-"));

  const uri = { type: "uri", uri: "file:///example.txt" };
  const rows = seedMessage(U2, (data) => ({
    ...data,
    files: (data.files as Record<string, unknown>[]).map((file) => ({ ...file, source: uri })),
  }))(fixture<RowsFixture>("session.json"));
  const { source, target } = await rewritten(rows, root.path);
  expectSameRows(source, target);
  const files = writtenData(target, "session_message", messageRow(U2)).files as Record<
    string,
    unknown
  >[];
  expect(files[0]?.source).toEqual(uri);
});

// 2.7.0 declares the session row's path and idle_outcome and the project row's name, icon_color, and commands
// nullable (session/sql.ts, project/sql.ts), so a null there is a value the row comes back with; the exemplar's
// values fill a document from elsewhere alone.
test("a session row's and its project row's null columns come back null, and a document from elsewhere takes the exemplar's", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-session-nulls-"));
  const profile: Profile = {
    ...PROFILE,
    exemplars: {
      ...PROFILE.exemplars,
      project: {
        ...PROFILE.exemplars.project,
        name: "Exemplar project",
        icon_color: "#000000",
        commands: '["bun run check"]',
      },
    },
  };
  const rows = fixture<RowsFixture>("session.json");
  const nulled = {
    ...rows,
    project: (rows.project ?? []).map((row) => ({
      ...row,
      name: null,
      icon_color: null,
      commands: null,
    })),
    session_v2: (rows.session_v2 ?? []).map((row) => ({
      ...row,
      path: null,
      idle_outcome: null,
    })),
  };
  const source = buildStore(
    join(root.path, "source"),
    fixture<SchemaFixture>("schema.json"),
    nulled,
  );
  const document = await readStore(join(root.path, "source"));
  const written = await write(document, profile, placedAt(join(root.path, "target"), WORKSPACE));
  expectSameRows(source, written.paths[0] ?? "");
  const files = await write(FRESH, profile, placedAt(join(root.path, "fresh"), WORKSPACE));
  const [session] = tableRows(files.paths[0] ?? "", "session_v2", "id");
  const [project] = tableRows(files.paths[0] ?? "", "project", "worktree");
  expect([session?.path, session?.idle_outcome]).toEqual(["", "succeeded"]);
  expect([project?.name, project?.icon_color, project?.commands]).toEqual([
    "Exemplar project",
    "#000000",
    '["bun run check"]',
  ]);
});

// 2.7.0 writes a message row's time_created column as its data's instant on insert and on both creation rewrites
// (projector.ts), and the writer keeps both time columns as read while the step names a start that is the instant
// its data read, so a store whose creation column differs, even past its update column, comes back as it was; an
// edited start moves the creation and floors the update at it, a start edited onto the creation column included,
// and a start removed takes the session's creation even where that is the instant the data read.
test("a message row's time columns come back as read while the step's start is the data's instant, and an edited or absent start moves the creation", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-row-times-"));
  const shifted = withRows((row) => ({ ...row, time_created: Number(row.time_created) + 7 }));
  const unchanged = await rewritten(shifted, join(root.path, "unchanged"));
  expectSameRows(unchanged.source, unchanged.target);
  const starts: Readonly<Record<string, string | undefined>> = {
    [A1]: "2025-01-15T10:00:02.250Z",
    [U2]: "2025-01-15T10:00:20.007Z",
    [U1]: undefined,
  };
  const moved = await rewritten(shifted, join(root.path, "moved"), (document) =>
    [A1, U2, U1].reduce(
      (edited, id) =>
        editStep(edited, stepWithId(id), (step) =>
          starts[id] === undefined
            ? omit(step, ["start_time"])
            : { ...step, start_time: starts[id] },
        ),
      document,
    ),
  );
  const rows = tableRows(moved.target, "session_message", "seq");
  const timesOf = (id: string): unknown[] => {
    const row = rows.find((candidate) => candidate.id === id);

    return [row?.time_created, row?.time_updated];
  };
  expect([timesOf(U1), timesOf(A1), timesOf(U2), timesOf(U3)]).toEqual([
    [1736935201000, 1736935201000],
    [1736935202250, 1736935203000],
    [1736935220007, 1736935220007],
    [1736935228007, 1736935228000],
  ]);
});

// A row whose usage reads as no metrics (a cost of zero alone, or zeros throughout) comes back as read while the
// step names none, and gives the step nothing to carry: metrics added to it are held to the columns like a fresh
// step's, so an empty record, one with no column key, and a zero cost alone go whole.
test("a row whose usage reads as none comes back as read, and a step read from it is held to the columns like a fresh one", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-zero-usage-"));

  const zeros = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };
  const rows = withRows(
    (row) => {
      if (row.id === A1) return { ...row, data: { ...dataOf(row), cost: 0 } };
      if (row.id === A2) return { ...row, data: { ...dataOf(row), cost: 0, tokens: zeros } };

      return row;
    },
    (row) => row,
    withoutUsage(fixture<RowsFixture>("session.json"), [A1, A2]),
  );
  const { source, target } = await rewritten(rows, join(root.path, "unchanged"));
  expectSameRows(source, target);
  const document = await readStore(join(root.path, "unchanged", "source"));
  const steps = document.trajectory.trajectories[0]?.steps ?? [];
  expect([steps[1]?.metrics, steps[2]?.metrics]).toEqual([undefined, undefined]);
  const added: readonly [number, Record<string, number>][] = [
    [1, {}],
    [1, { duration_ms: 10 }],
    [2, { cost_usd: 0 }],
  ];
  for (const [index, metrics] of added) {
    const edited = editStep(
      document,
      (step) => step === steps[index],
      (step) => ({ ...step, metrics }),
    );
    const home = join(root.path, `${index}-${Object.keys(metrics).join("-") || "empty"}`);
    expect(refusedPaths(await refusalOf(edited, home)), JSON.stringify(metrics)).toEqual([
      `steps[${index}].metrics`,
    ]);
  }
});

// An unchanged row keeps its finish and what the store bound to the response: a finish of stop beside tool parts
// reads as `tools`, as tool-calls does, so the row writes back as read, its raw finish and bound fields with it.
test("to(from(s)) of a row whose finish says stop beside its tool parts writes the row back as read", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-stop-"));
  const source = join(root.path, "source");
  const target = join(root.path, "target");

  const rows = withRows((row) =>
    row.id === A1
      ? {
          ...row,
          data: {
            ...dataOf(row),
            finish: "stop",
            rawFinish: "end_turn",
            credentialID: "cred_keep",
            native: { tag: "keep-me" },
          },
        }
      : row,
  );
  const sourceDb = buildStore(source, fixture<SchemaFixture>("schema.json"), rows);
  const document = await readStore(source);
  expect(document.trajectory.trajectories[0]?.steps[1]?.stop_reason).toBe("tools");

  const files = await write(document, PROFILE, placedAt(target, WORKSPACE));
  expect(tableRows(files.paths[0] ?? "", "session_message", "seq")).toEqual(
    tableRows(sourceDb, "session_message", "seq"),
  );
});

// The project id the written row and the derived header name, as 2.6.7 resolves it (session/project.ts): the
// origin's normalized URL under `git-remote:`, else the repository's cached id file, else the smallest root commit,
// else the main worktree's directory digest; a directory under no repository takes its own digest. Each case is a
// repository built here under a home of its own, so no global configuration reaches git.

function directoryId(path: string): string {
  return Hash.fast(`directory:${path}`);
}

interface ProjectScratch {
  readonly root: string;
  /** The project the discovery resolves at the directory, as the files' host tree and the claimed workspace both, git under the scratch home. */
  at(directory: string): ProjectRoot;
  git(cwd: string, ...args: string[]): string;
  repository(name: string, commits: number): string;
  commit(cwd: string, message: string): void;
  [Symbol.dispose](): void;
}

// A root to build repositories under, and the home git runs with (no global configuration, no system one).
function projectScratch(): ProjectScratch {
  const scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-project-"));
  const root = scratch.path;
  const commit = (cwd: string, message: string): void => {
    git(cwd, root, ["commit", "-q", "--allow-empty", "-m", message]);
  };
  const repository = (name: string, commits: number): string => {
    const directory = join(root, name);
    initRepository(directory, root);
    for (let index = 0; index < commits; index++) commit(directory, `commit ${index}`);

    return directory;
  };

  return {
    root,
    at: (directory) => resolvedProject({ workspace: directory, tree: directory, userHome: root }),
    git: (cwd, ...args) => git(cwd, root, args),
    repository,
    commit,
    [Symbol.dispose]: () => scratch[Symbol.dispose](),
  };
}

test("a directory under no repository takes the digest of its own resolved path, one that does not exist included", () => {
  using place = projectScratch();
  const plain = join(place.root, "plain");
  mkdirSync(plain);

  expect(projectIdOf(place.at(plain))).toBe(directoryId(plain));
  expect(projectIdOf(place.at("/home/example/absent"))).toBe(directoryId("/home/example/absent"));
});

test.each([
  ["an https URL with a mixed-case host and .git", "https://Example.com/octocat/Example.git"],
  ["the scp form", "git@example.com:octocat/Example.git"],
  ["an ssh URL with a trailing slash", "ssh://git@example.com/octocat/Example/"],
])("an origin with a host, %s, names the project by the normalized URL's digest", (_name, url) => {
  using place = projectScratch();
  const repository = place.repository("remote", 1);
  place.git(repository, "remote", "add", "origin", url);

  expect(projectIdOf(place.at(repository))).toBe(REMOTE_ID);
});

// 2.7.0 takes the nearest `.git` or `.hg` (project.ts resolve, fs.up with both targets): under `.hg` the id cached
// in `.hg/opencode` names the project first, and with none cached and no hg answering, the directory digest of the
// root; an `.hg` nearer than a repository's `.git` wins. The writer's row and the request's header share the rule.
test("a workspace under .hg takes the id cached in .hg/opencode, else the smallest root changeset hg gives, else its root's directory digest; a nearer .hg wins over .git", async () => {
  using place = projectScratch();
  const cached = join(place.root, "cached");
  mkdirSync(join(cached, ".hg"), { recursive: true });
  writeFileSync(join(cached, ".hg", "opencode"), "hg-cached-id\n");
  expect(projectIdOf(place.at(cached))).toBe("hg-cached-id");
  expect(projectIdOf(place.at(join(cached, "sub")))).toBe("hg-cached-id");

  const bare = join(place.root, "bare");
  mkdirSync(join(bare, ".hg"), { recursive: true });
  // No hg on PATH answers for the empty store, whatever the host has.
  await onPath("", async () => {
    expect(projectIdOf(place.at(bare))).toBe(directoryId(bare));
  });

  // Several roots: the harness sorts the printed nodes and takes the smallest (project.ts hgRoot), as it does
  // git's root commits; an hg standing in on PATH prints two.
  const bin = join(place.root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "hg"), "#!/bin/sh\nprintf 'ffff\\n0000\\n'\n", { mode: 0o755 });
  const repository = place.repository("outer", 1);
  const inner = join(repository, "inner");
  mkdirSync(join(inner, ".hg"), { recursive: true });
  writeFileSync(join(inner, ".hg", "opencode"), "inner-hg-id\n");
  await onPath(pathWith(bin), async () => {
    expect(projectIdOf(place.at(bare))).toBe("0000");
    // The cached id comes before the root hg answers with (hgDiscover: previous, then hgRoot), under either store.
    expect(projectIdOf(place.at(cached))).toBe("hg-cached-id");
    expect(projectIdOf(place.at(inner))).toBe("inner-hg-id");
  });
});

test("an origin that is a local path or a file URL is no remote: the root commit names the project", () => {
  using place = projectScratch();
  const repository = place.repository("local", 2);
  const root = place.git(repository, "rev-list", "--max-parents=0", "HEAD");
  place.git(repository, "remote", "add", "origin", join(place.root, "origin.git"));
  expect(projectIdOf(place.at(repository))).toBe(root);

  place.git(repository, "remote", "set-url", "origin", `file://${join(place.root, "origin.git")}`);
  expect(projectIdOf(place.at(repository))).toBe(root);
});

test("a history with two root commits names the project by the smaller", () => {
  using place = projectScratch();
  const repository = place.repository("roots", 1);
  const branch = place.git(repository, "symbolic-ref", "--short", "HEAD");
  place.git(repository, "checkout", "-q", "--orphan", "other");
  place.commit(repository, "other root");
  place.git(repository, "checkout", "-q", branch);
  place.git(repository, "merge", "-q", "--allow-unrelated-histories", "--no-edit", "other");
  const roots = place.git(repository, "rev-list", "--max-parents=0", "HEAD").split("\n").toSorted();

  expect(roots).toHaveLength(2);
  expect(projectIdOf(place.at(repository))).toBe(roots[0] ?? "");
});

test("the repository's cached id file stands before the root commit and after the remote", () => {
  using place = projectScratch();
  const repository = place.repository("cached", 1);
  writeFileSync(join(repository, ".git", "opencode"), "example-project-id-0001\n");
  expect(projectIdOf(place.at(repository))).toBe("example-project-id-0001");

  place.git(repository, "remote", "add", "origin", "https://example.com/octocat/Example");
  expect(projectIdOf(place.at(repository))).toBe(REMOTE_ID);
});

test("an unborn repository with no remote takes the digest of its top level, from a subdirectory and from an orphan linked worktree", () => {
  using place = projectScratch();
  const repository = place.repository("unborn", 0);
  const nested = join(repository, "sub", "dir");
  mkdirSync(nested, { recursive: true });
  place.git(repository, "worktree", "add", "--orphan", "-b", "side", join(place.root, "side"));

  expect(projectIdOf(place.at(repository))).toBe(directoryId(repository));
  expect(projectIdOf(place.at(nested))).toBe(directoryId(repository));
  expect(projectIdOf(place.at(join(place.root, "side")))).toBe(directoryId(repository));
});

// The live writer's host fallback reads a bare `.git` as the harness's own resolve does (git.ts repo.discover: git
// prints its two directories and exits 128, and the directory itself is the work tree), so the origin names the
// project there as it does in a checkout.
test("the writer's host fallback names a bare .git repository by its origin, as the harness's resolve does", () => {
  using place = projectScratch();
  const bare = join(place.root, "bare");
  mkdirSync(bare);
  place.git(place.root, "init", "-q", "--bare", join(bare, ".git"));
  place.git(bare, "remote", "add", "origin", "https://example.com/octocat/Example");

  expect(hostProjectId({ workspace: bare, tree: bare, userHome: place.root })).toBe(REMOTE_ID);
  expect(hostProjectId({ workspace: place.root, tree: place.root, userHome: place.root })).toBe(
    directoryId(place.root),
  );
});

test("a .git that is no git directory to git (an empty directory) is refused by name, pointing at the live run", () => {
  using place = projectScratch();
  const broken = join(place.root, "broken");
  mkdirSync(join(broken, ".git"), { recursive: true });

  expect(() => projectIdOf(place.at(broken))).toThrow(
    `${join(broken, ".git")} is no git directory to git`,
  );
  expect(() => projectIdOf(place.at(broken))).toThrow("run with --live");
});

// The Responses body names the session in prompt_cache_key, so the derive must name the session the write gives
// the document: the id follows the trajectory id and its start, never a draw. The session's and the trajectory's
// starts are set before the first step's, so the id shows which of the two it read.
test("a document whose id is no ses_ one writes under the same session id in two homes, derived from the id and the header's start, else the first step's, else its digest, and one with a ses_ id keeps it", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-ids-"));

  const headerStart = "2026-02-01T07:59:00.000Z";
  const foreign: SessionDocument = {
    ...FRESH,
    trajectory: {
      ...FRESH.trajectory,
      sessions: FRESH.trajectory.sessions.map((session) => ({
        ...session,
        session_id: "doc-1",
        session: { ...session.session, start_time: headerStart },
      })),
      trajectories: FRESH.trajectory.trajectories.map((trajectory) => ({
        ...trajectory,
        session_id: "doc-1",
        trajectory_id: "doc-1",
        trajectory: { ...trajectory.trajectory, start_time: headerStart },
      })),
    },
  };
  const first = await write(foreign, PROFILE, placedAt(join(root.path, "one"), WORKSPACE));
  const second = await write(foreign, PROFILE, placedAt(join(root.path, "two"), WORKSPACE));
  const [trajectory] = foreign.trajectory.trajectories;
  if (trajectory === undefined) throw new Error("the fixture has no trajectory");

  expect(first.sessionId).toBe(second.sessionId);
  expect(first.sessionId).toBe(sessionIdOf(trajectory));
  expect(first.sessionId).toMatch(/^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
  expect(sessionIdOf({ ...trajectory, trajectory_id: "doc-2" })).not.toBe(first.sessionId);

  // The time half is the trajectory's start, else its first step's, else the first six bytes of the id's digest:
  // never the clock, which the derive could not repeat.
  const tail = first.sessionId.slice(16);
  const at = (iso: string) => Date.parse(iso).toString(16).padStart(12, "0");
  const withoutStart = omit(trajectory.trajectory, ["start_time"]);
  expect(first.sessionId).toBe(`ses_${at(headerStart)}${tail}`);
  const [firstStep] = trajectory.steps;
  if (firstStep?.start_time === undefined) throw new Error("the fixture's first step has no start");
  expect(firstStep.start_time).not.toBe(headerStart);
  expect(sessionIdOf({ ...trajectory, trajectory: withoutStart })).toBe(
    `ses_${at(firstStep.start_time)}${tail}`,
  );
  const timeless = {
    ...trajectory,
    trajectory: withoutStart,
    steps: trajectory.steps.map((step) => omit(step, ["start_time"])),
  };
  const digest = createHash("sha256").update("doc-1").digest();
  expect(sessionIdOf(timeless)).toBe(`ses_${digest.subarray(0, 6).toString("hex")}${tail}`);

  const kept = await write(FRESH, PROFILE, placedAt(join(root.path, "kept"), WORKSPACE));
  expect(kept.sessionId).toBe("ses_fresh00000000000000000000001");
});

// 2.7.0 stores an agent-switched row when a session is resumed under another agent (`--agent`), before the turn's
// prompt, naming the agent the session row's column had where it had one; the fixture holds one with it. A switch
// off an empty column names none: the fixture's own switch so, and a switch before the first prompt (the column
// filled for the fixture's to name), each rewrite byte for byte and read where they sit, on the step before the
// prompt or on the header where no step precedes it.
test("an agent-switched row off an empty column rewrites as read, on the step before its prompt and leading the session", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-agent-switched-"));
  const rows = fixture<RowsFixture>("session.json");
  const g1 = "msg_example0000000000000000g1";
  const onStep = await rewritten(
    withRows((row) => (row.id === g1 ? { ...row, data: omit(dataOf(row), ["previous"]) } : row)),
    join(root.path, "on-step"),
  );
  expectSameRows(onStep.source, onStep.target);
  const stepped = await readStore(join(root.path, "on-step", "source"));
  const steps = stepped.trajectory.trajectories[0]?.steps ?? [];
  const secondPrompt = steps.findIndex((step, index) => step.source === "user" && index > 0);
  expect(verbatimExtension("step", steps[secondPrompt - 1] ?? {})?.record.idle).toEqual([
    expect.objectContaining({ id: "msg_example0000000000000000i1", outcome: "succeeded" }),
    {
      id: g1,
      seq: 30,
      time_created: 1736935219900,
      time_updated: 1736935219900,
      type: "agent-switched",
      time: { created: 1736935219900 },
      agent: "build",
    },
  ]);

  const leading = agentSwitchedRow(ROOT, 4);
  const led = await rewritten(
    {
      ...rows,
      session_message: (rows.session_message ?? []).flatMap((row) =>
        row.id === U1 ? [leading, row] : [row],
      ),
    },
    join(root.path, "leading"),
  );
  expectSameRows(led.source, led.target);
  const document = await readStore(join(root.path, "leading", "source"));
  const header = verbatimExtension(
    "trajectory",
    document.trajectory.trajectories[0]?.trajectory ?? { agent: { name: "x" } },
  )?.record as JsonObject | undefined;
  expect(header?.leading_idle).toEqual([turnRow(leading)]);
});

// The harness cuts a result past its limits as the tool returns it and saves the whole text to a file the row's
// metadata names (2.7.0 tool-output.ts truncate, measured in the fence): the reader gives the whole text back
// and the writer puts the cut row back as read, the whole text laid under the target store's own tool-output
// folder by the file's name, where the reader finds it once the recorded path is gone.
test("to(from(s)) of a store holding a cut result writes the row back byte for byte and lays the whole output beside the target store, by the recorded file's name", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-cut-"));
  const source = join(root.path, "source");
  const target = join(root.path, "target");
  const again = join(root.path, "again");
  const recorded = join(source, ...DATA_DIR, "tool-output", "tool_000000000000aaaaaaaaaaaaaa");
  const cut = cutLog(recorded);
  const rows = withRows(
    (row) => row,
    (row) =>
      row.call_id === "call_read_1"
        ? {
            ...row,
            data: {
              ...dataOf(row),
              state: {
                status: "completed",
                input: { path: "/home/example/project/notes.txt" },
                content: [{ type: "text", text: cut }],
                metadata: { truncated: true, outputPath: recorded },
              },
            },
          }
        : row,
  );
  const sourceDb = buildStore(source, fixture<SchemaFixture>("schema.json"), rows);
  outputFileSync(recorded, WHOLE_LOG);
  const outputOf = (document: SessionDocument): string | undefined => {
    const part = document.trajectory.trajectories[0]?.steps[1]?.actions?.[0]?.output?.[0];

    return part?.type === "text" ? part.text : undefined;
  };

  const document = await readStore(source);
  expect(outputOf(document)).toBe(WHOLE_LOG);
  const files = await write(document, PROFILE, placedAt(target, WORKSPACE));
  expectSameRows(sourceDb, files.paths[0] ?? "");
  const laid = join(target, ...DATA_DIR, "tool-output", basename(recorded));
  expect(readFileSync(laid, "utf8")).toBe(WHOLE_LOG);

  // The written store read where the recorded path is gone: the namesake beside it gives the whole text, and a
  // write of that reading lays it once more; with neither file the cut text is the output, and nothing is laid.
  rmSync(recorded);
  const back = await readStore(target);
  expect(outputOf(back)).toBe(WHOLE_LOG);
  const onward = await write(back, PROFILE, placedAt(again, WORKSPACE));
  expectSameRows(sourceDb, onward.paths[0] ?? "");
  expect(readFileSync(join(again, ...DATA_DIR, "tool-output", basename(recorded)), "utf8")).toBe(
    WHOLE_LOG,
  );
  rmSync(laid);
  rmSync(join(again, ...DATA_DIR, "tool-output", basename(recorded)));
  const gone = await readStore(target);
  expect(outputOf(gone)).toBe(cut);
  const last = join(root.path, "last");
  const lastFiles = await write(gone, PROFILE, placedAt(last, WORKSPACE));
  expectSameRows(sourceDb, lastFiles.paths[0] ?? "");
  expect(existsSync(join(last, ...DATA_DIR, "tool-output"))).toBe(false);
});

// A document from elsewhere carries its results whole; the store holds each as the harness would have stored it
// (measured at 2.7.0): a shell result cut by the shell tool's own rule, its file under the project's shell
// folder and no path in its metadata; any other tool's result cut by the rule every result passes, its file under
// tool-output and named in its metadata; a short one whole with `truncated` false. The file names are the writer's
// own spelling (the call's instant, then a digest tail), identity fields like a minted message id.
test("from(to(x)) of results past the limits is x, the rows holding the harness's cut of each and the whole text laid at the file its note names", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-long-"));
  const home = root.path;
  const files = await write(LONG_RESULTS, PROFILE, placedAt(home, WORKSPACE));
  const database = files.paths[0] ?? "";
  const [project] = tableRows(database, "project", "id");
  const stateOf = (callId: string) =>
    (
      writtenData(database, "session_part", callRow(callId)) as {
        state: JsonObject;
      }
    ).state;
  const noteFile = (state: JsonObject): string => {
    const text = String((state.content as JsonObject[])[0]?.text);
    const named = /full output saved to ([^\]]+)\]/.exec(text)?.[1];
    if (named === undefined) throw new Error("the row's note names no file");

    return named;
  };

  const shell = stateOf(LONG_CALLS.shell);
  const shellFile = noteFile(shell);
  expect(shell).toEqual({
    status: "completed",
    input: { command: "seq 1 2100" },
    content: [{ type: "text", text: cutLog(shellFile) }],
    metadata: { status: "completed", truncated: true },
  });
  expect(dirname(shellFile)).toBe(join(home, ...DATA_DIR, "shell", String(project?.id)));
  expect(basename(shellFile)).toMatch(/^sh_[0-9a-f]{12}[0-9A-Za-z]{14}\.out$/);
  expect(readFileSync(shellFile, "utf8")).toBe(WHOLE_LOG);

  const wide = stateOf(LONG_CALLS.wide);
  const wideFile = noteFile(wide);
  expect(wide).toEqual({
    status: "completed",
    input: { path: `${WORKSPACE}/bundle.min.js` },
    content: [{ type: "text", text: cutWide(wideFile) }],
    metadata: { truncated: true, outputPath: wideFile },
  });
  expect(dirname(wideFile)).toBe(join(home, ...DATA_DIR, "tool-output"));
  expect(basename(wideFile)).toMatch(/^tool_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
  // The writer's own spelling of the name, as it spells a minted session id: the call's completion instant in hex
  // (the harness packs its instant with a counter and draws the tail at random).
  expect(Number.parseInt(basename(wideFile).slice(5, 17), 16)).toBe(
    Date.parse("2026-02-01T08:00:03.400Z"),
  );
  expect(readFileSync(wideFile, "utf8")).toBe(WIDE_LINE);

  expect(stateOf(LONG_CALLS.short)).toEqual({
    status: "completed",
    input: { path: `${WORKSPACE}/notes.txt` },
    content: [{ type: "text", text: "1: a short note\n" }],
    metadata: { truncated: false },
  });

  expectLongResultsBack(await readStore(home, files.sessionId));
});

// The long-results document as a read of its written store gives it back: the titles the writer gave, the rest as it was.
function expectLongResultsBack(back: SessionDocument): void {
  const [session] = LONG_RESULTS_TRAJECTORY.sessions;
  const [entry] = LONG_RESULTS_TRAJECTORY.trajectories;
  if (session === undefined || entry === undefined) throw new Error("the document is short");
  expect(withoutNamespace(back.trajectory)).toEqual({
    ...LONG_RESULTS_TRAJECTORY,
    sessions: [
      { ...session, session: { ...omit(session.session, ["start_time"]), title: SESSION_TITLE } },
    ],
    trajectories: [{ ...entry, trajectory: { ...entry.trajectory, title: SESSION_TITLE } }],
  });
}

// A session's files are its database and the whole outputs of its cut results as this store holds them (locate.ts
// files), so a copy of them under another home is the session whole: the build copies one process's session by them
// between turns and reads the copy back, and each output's own place under the copy's store is where the reader
// finds it once the recorded path is gone. The copy's own files are under its home while the first home stands,
// the notes still naming the first home's files (copySession refuses a file outside the home).
test("the session's files name the whole outputs beside the database, and the session copied by them to another home reads back whole with the first home gone", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-files-"));
  const home = join(root.path, "home");
  const written = await write(LONG_RESULTS, PROFILE, placedAt(home, WORKSPACE));
  const database = written.paths[0] ?? "";
  const [project] = tableRows(database, "project", "id");
  const listed = files(home, written.sessionId);
  expect(listed[0]).toBe(database);
  const outputs = listed.filter((file) => !file.startsWith(database));
  expect(outputs.map((file) => relative(join(home, ...DATA_DIR), dirname(file)))).toEqual([
    join("shell", String(project?.id)),
    "tool-output",
  ]);
  expect(outputs.every((file) => existsSync(file))).toBe(true);

  const moved = join(root.path, "moved");
  await copySession(listed, home, moved);
  const copied = files(moved, written.sessionId);
  expect(copied.map((file) => relative(moved, file))).toEqual(
    listed.map((file) => relative(home, file)),
  );
  rmSync(home, { recursive: true });
  expectLongResultsBack(await readStore(moved, written.sessionId));
});

// A store whose call_read_1 result is the cut of WHOLE_LOG under a recorded file, read, the result replaced by
// `replacement`, and written to a target: the replacement is a new result, saved whole under the target's own
// tool-output directory and cut again over that file, never the old row with its file reference, and a read of the
// target gives the replacement back.
async function replacedCutResult(
  root: string,
  replacement: (recorded: string) => string,
): Promise<{ recorded: string; file: string; content: JsonObject[] }> {
  const source = join(root, "source");
  const target = join(root, "target");
  const recorded = join(source, ...DATA_DIR, "tool-output", "tool_000000000000aaaaaaaaaaaaaa");
  const rows = withRows(
    (row) => row,
    (row) =>
      row.call_id === "call_read_1"
        ? {
            ...row,
            data: {
              ...dataOf(row),
              state: {
                status: "completed",
                input: { path: "/home/example/project/notes.txt" },
                content: [{ type: "text", text: cutLog(recorded) }],
                metadata: { truncated: true, outputPath: recorded },
              },
            },
          }
        : row,
  );
  buildStore(source, fixture<SchemaFixture>("schema.json"), rows);
  outputFileSync(recorded, WHOLE_LOG);
  const document = await readStore(source);
  const text = replacement(recorded);
  const replaced = edited<Action>(
    document,
    ["trajectories", 0, "steps", 1, "actions", 0],
    (action) => ({ ...action, output: [{ type: "text", text }] }),
  );

  const files = await write(replaced, PROFILE, placedAt(target, WORKSPACE));
  const state = writtenData(files.paths[0] ?? "", "session_part", callRow("call_read_1")).state as {
    content: JsonObject[];
    metadata: JsonObject;
  };
  const file = String(state.metadata.outputPath);
  expect(state.metadata.truncated).toBe(true);
  expect(dirname(file)).toBe(join(target, ...DATA_DIR, "tool-output"));
  expect(readFileSync(file, "utf8")).toBe(text);
  const back = await readStore(target);
  const part = back.trajectory.trajectories[0]?.steps[1]?.actions?.[0]?.output?.[0];
  expect(part?.type === "text" ? part.text : undefined).toBe(text);
  return { recorded, file, content: state.content };
}

// An edit inside the lines the cut omits leaves the head, the tail and the note as they were, so the row's text
// cut again would read unchanged: the reader's digest of the whole output it restored is what tells the edit.
test("an edit inside the omitted middle of a restored cut result is a new result: cut again under its own file, never written back as the old row", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-middle-"));
  const editedLog = WHOLE_LOG.replace("\n1050\n", "\n9999\n");
  expect(editedLog).not.toBe(WHOLE_LOG);
  const { file, content } = await replacedCutResult(root.path, () => editedLog);
  expect(content).toEqual([{ type: "text", text: cutLog(file) }]);
});

// A whole output the reader restored is the call's result from then on: an edit that puts the row's own excerpt in
// its place is a new result (the reader never gave the excerpt back), cut again under its own file with the old note
// among the lines cut, never the old row written back with its text and file reference, which a later read would
// restore the whole text from.
test("a restored result replaced by the row's own excerpt is a new result, never the old row with its file", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-excerpt-"));
  const { recorded, file, content } = await replacedCutResult(root.path, (recorded) =>
    cutLog(recorded),
  );
  expect(file).not.toBe(recorded);
  expect(content).toEqual([{ type: "text", text: cutExcerpt(recorded, file) }]);
});

// 2.7.0 writes some responses with their parts inline in the message row; a cut result there keeps its file all the
// same, so the carried whole output is laid beside the target store as for a part row.
test("to(from(s)) of a cut result held inline in its message row lays the whole output beside the target store", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-inline-cut-"));
  const source = join(root.path, "source");
  const target = join(root.path, "target");
  const recorded = join(source, ...DATA_DIR, "tool-output", "tool_000000000000aaaaaaaaaaaaaa");
  const rows = fixture<RowsFixture>("session.json");
  const inline = (rows.session_part ?? [])
    .filter((row) => row.message_id === A1)
    .map((row) => {
      const data = row.data as JsonObject;
      if (row.call_id !== "call_read_1") return data;

      return {
        ...data,
        state: {
          status: "completed",
          input: { path: "/home/example/project/notes.txt" },
          content: [{ type: "text", text: cutLog(recorded) }],
          metadata: { truncated: true, outputPath: recorded },
        },
      };
    });
  const sourceDb = buildStore(source, fixture<SchemaFixture>("schema.json"), {
    ...rows,
    session_message: (rows.session_message ?? []).map((row) =>
      row.id === A1 ? { ...row, data: { ...dataOf(row), content: inline } } : row,
    ),
    session_part: (rows.session_part ?? []).filter((row) => row.message_id !== A1),
  });
  outputFileSync(recorded, WHOLE_LOG);

  const document = await readStore(source);
  const files = await write(document, PROFILE, placedAt(target, WORKSPACE));
  expectSameRows(sourceDb, files.paths[0] ?? "");
  expect(readFileSync(join(target, ...DATA_DIR, "tool-output", basename(recorded)), "utf8")).toBe(
    WHOLE_LOG,
  );
});

// The digest the reader leaves on a restored result covers the text items as a list: joining the shell tool's cut
// output and its exit notice into one item, moving the output's last line to the front of the notice, or dropping
// the output's final newline before the notice, leaves the joined text as it was and is an edit all the same.
test("an edit that moves an item boundary or drops the final newline of a restored shell result is a new result, cut again under its own file", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-boundary-"));
  const source = join(root.path, "source");
  const recorded = join(
    source,
    ...DATA_DIR,
    "shell",
    "project",
    "sh_000000000000aaaaaaaaaaaaaa.out",
  );
  const rows = withRows(
    (row) => row,
    (row) =>
      row.call_id === "call_read_1"
        ? {
            ...row,
            data: {
              ...dataOf(row),
              name: "shell",
              state: {
                status: "completed",
                input: { command: "seq 1 2100; exit 1" },
                content: [
                  { type: "text", text: cutLog(recorded) },
                  { type: "text", text: "Exit code: 1" },
                ],
                metadata: { status: "completed", truncated: true, exit: 1 },
              },
            },
          }
        : row,
  );
  buildStore(source, fixture<SchemaFixture>("schema.json"), rows);
  outputFileSync(recorded, WHOLE_LOG);
  const document = await readStore(source);
  const outputOf = (given: SessionDocument) =>
    given.trajectory.trajectories[0]?.steps[1]?.actions?.[0]?.output ?? [];
  expect(outputOf(document)).toEqual([
    { type: "text", text: WHOLE_LOG },
    { type: "text", text: "Exit code: 1" },
  ]);

  const edits: Record<string, readonly { readonly type: "text"; readonly text: string }[]> = {
    joined: [{ type: "text", text: `${WHOLE_LOG}Exit code: 1` }],
    shifted: [
      { type: "text", text: WHOLE_LOG.slice(0, -"2100\n".length) },
      { type: "text", text: "2100\nExit code: 1" },
    ],
    unterminated: [
      { type: "text", text: WHOLE_LOG.slice(0, -1) },
      { type: "text", text: "Exit code: 1" },
    ],
  };
  for (const [name, output] of Object.entries(edits)) {
    const target = join(root.path, name);
    const changed = edited<Action>(
      document,
      ["trajectories", 0, "steps", 1, "actions", 0],
      (action) => ({ ...action, output: [...output] }),
    );
    const files = await write(changed, PROFILE, placedAt(target, WORKSPACE));
    const state = writtenData(files.paths[0] ?? "", "session_part", callRow("call_read_1"))
      .state as {
      content: JsonObject[];
    };
    const note = /full output saved to ([^\]]+)\]/.exec(String(state.content[0]?.text))?.[1];
    expect(note, name).toBeDefined();
    expect(dirname(String(note)).startsWith(join(target, ...DATA_DIR, "shell")), name).toBe(true);
    expect(readFileSync(String(note), "utf8"), name).toBe(String(output[0]?.text));
    expect(outputOf(await readStore(target)), name).toEqual(output);
  }
});
