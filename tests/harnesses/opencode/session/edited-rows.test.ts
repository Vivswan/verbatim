// The rows an edited step takes and the record's keys that go with the edit: a key the store binds to a value
// goes with that value's edit, an annotation it binds to nothing rides on any edit, and the unchanged row beside
// it comes back byte for byte in the store's key order (OWN_KEYS, one unchanged and one changed case per key). A
// stale key riding along on an edit, a record joined to its part by position, or the session's usage columns
// summed instead of moved would show here. What comes back as read is round-trip.test.ts.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getInUnsafe, setInUnsafe, updateInUnsafe } from "@thi.ng/paths";
import { attemptAsync, omit } from "es-toolkit";
import { sha256Urn } from "../../../../src/atif/document/blobs.ts";
import {
  type Action,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
  verbatimExtension,
} from "../../../../src/atif/document/records.ts";
import { writeLessRefused } from "../../../../src/harnesses/contract/harness/harness.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { withoutFields } from "../../../../src/harnesses/contract/walk/paths.ts";
import { RECORD_KEYS } from "../../../../src/harnesses/contract/walk/walk.ts";
import { harness } from "../../../../src/harnesses/opencode/harness/harness.ts";
import { write } from "../../../../src/harnesses/opencode/session/write.ts";
import { fieldPath, type JsonObject } from "../../../../src/shared/json.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { FRESH, FRESH_TRAJECTORY, PIXEL, WORKSPACE } from "../harness/foreign.ts";
import { refusalOf, refusedPaths } from "../harness/refusals.ts";
import {
  A1,
  buildStore,
  callRow,
  dataOf,
  editStep,
  expectSameRows,
  fixture,
  fixtureDocument,
  MENTION,
  mediaRows,
  messageRow,
  PROFILE,
  type RowsFixture,
  readStore,
  rewritten,
  type SchemaFixture,
  SECOND_PIXEL,
  seedMessage,
  stepWithId,
  switchedRow,
  tableRows,
  toolRecord,
  turnRow,
  U2,
  withBlob,
  withRows,
  writtenData,
} from "../harness/store.ts";

// Nearly every test builds the fixture store and writes it back, so the file runs under the store cap.
setDefaultTimeout(STORE_CAP);

const NS = VERBATIM_EXTENSION_NAMESPACE;

const C1 = "msg_example0000000000000000c1";
const A3 = "msg_example0000000000000000a3";

test("an edited step wins over the identity record it still carries: its times, its stop reason, and a cleared tool error follow the ATIF fields", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-edit-"));
  const source = join(scratch.path, "source");
  const target = join(scratch.path, "target");

  buildStore(source, fixture<SchemaFixture>("schema.json"), fixture<RowsFixture>("session.json"));
  const document = await readStore(source);
  const [root] = document.trajectory.trajectories;
  if (root === undefined) throw new Error("the fixture has no trajectory");

  const steps = root.steps.map((step, index) => {
    if (index === 1)
      return {
        ...step,
        start_time: "2025-01-15T10:00:02.250Z",
        end_time: "2025-01-15T10:00:03.750Z",
        stop_reason: "max_tokens",
      };
    if (index === 2) {
      const actions = (step.actions ?? []).map((action) => {
        const kept = omit(action, ["errored", "error"]);

        return action.action_id === "call_read_2"
          ? { ...kept, output: [{ type: "text" as const, text: "found after all" }] }
          : action;
      });

      return { ...step, actions };
    }

    return step;
  });
  const edited = {
    blobs: document.blobs,
    trajectory: { ...document.trajectory, trajectories: [{ ...root, steps }] },
  };
  const files = await write(edited, PROFILE, placedAt(target, WORKSPACE));
  const messages = tableRows(files.paths[0] ?? "", "session_message", "seq");
  expect(messages[1]?.time_created).toBe(1736935202250);
  const first = JSON.parse(String(messages[1]?.data)) as {
    time: Record<string, number>;
    finish: string;
    rawFinish: string;
  };
  expect([first.finish, first.rawFinish]).toEqual(["length", "max_tokens"]);
  // The stream marks are instants of the stream the row recorded: a moved start takes neither along.
  expect(first.time).toEqual({ created: 1736935202250, completed: 1736935203750 });
  const parts = tableRows(files.paths[0] ?? "", "session_part", "message_id, ordinal");
  const healed = JSON.parse(String(parts.find((row) => row.call_id === "call_read_2")?.data)) as {
    state: Record<string, unknown>;
  };
  expect(healed.state).toEqual({
    status: "completed",
    input: { path: "/home/example/project/missing.txt" },
    content: [{ type: "text", text: "found after all" }],
    metadata: { truncated: false },
  });
});

test("edited action times set the part row's times, the embedded ones included", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-times-"));
  const source = join(root.path, "source");
  const target = join(root.path, "target");

  buildStore(source, fixture<SchemaFixture>("schema.json"), fixture<RowsFixture>("session.json"));
  const document = await readStore(source);
  const [first] = document.trajectory.trajectories;
  if (first === undefined) throw new Error("the fixture has no trajectory");

  const steps = updateInUnsafe(first.steps, [1, "actions"], (actions: readonly Action[]) =>
    actions.map((action) => ({
      ...action,
      start_time: "2025-01-15T10:00:02.100Z",
      end_time: "2025-01-15T10:00:03.900Z",
    })),
  ) as Step[];
  const edited = {
    blobs: document.blobs,
    trajectory: { ...document.trajectory, trajectories: [{ ...first, steps }] },
  };
  const files = await write(edited, PROFILE, placedAt(target, WORKSPACE));
  const row = tableRows(files.paths[0] ?? "", "session_part", "message_id, ordinal").find(
    (part) => part.call_id === "call_read_1",
  );
  expect([row?.time_created, row?.time_updated]).toEqual([1736935202100, 1736935203900]);
  const embedded = JSON.parse(String(row?.data)) as { time: Record<string, number> };
  expect(embedded.time).toEqual({
    created: 1736935202100,
    ran: 1736935202100,
    completed: 1736935203900,
  });
});

// The fixture rows with the first read's metadata carrying the read tool's own preview beside the cut rule's word.
function withPreview(rows: RowsFixture): RowsFixture {
  return withRows(
    (row) => row,
    (row) =>
      row.call_id === "call_read_1"
        ? {
            ...row,
            data: {
              ...dataOf(row),
              state: {
                ...(dataOf(row).state as JsonObject),
                metadata: { preview: "teh note", truncated: false }, // typos: ignore
              },
            },
          }
        : row,
    rows,
  );
}

// The record's own keys describe the call as read, its input included: an edited call is rendered from the ATIF
// alone with the cut rule's word in its metadata's place (gaps `tool-output`), so a stale patch never rides along,
// while an unchanged call keeps them.
test("an edited call's input drops the record's metadata for the cut rule's own, and an unchanged call keeps the tool's", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-metadata-"));
  const source = join(root.path, "source");
  const target = join(root.path, "target");

  // The changed call carries metadata of the tool's own beside the cut rule's word, so the drop is seen.
  buildStore(source, fixture<SchemaFixture>("schema.json"), withPreview(fixture("session.json")));
  const document = await readStore(source);
  const [entry] = document.trajectory.trajectories;
  if (entry === undefined) throw new Error("the fixture has no trajectory");

  const steps = entry.steps.map((step) =>
    step.actions === undefined
      ? step
      : {
          ...step,
          actions: step.actions.map((action) =>
            action.action_id === "call_read_1"
              ? { ...action, arguments: { path: "/home/example/project/other.txt" } }
              : action,
          ),
        },
  );
  const edited = {
    blobs: document.blobs,
    trajectory: { ...document.trajectory, trajectories: [{ ...entry, steps }] },
  };
  const files = await write(edited, PROFILE, placedAt(target, WORKSPACE));
  const parts = tableRows(files.paths[0] ?? "", "session_part", "message_id, ordinal");
  const stateOf = (callId: string) =>
    (
      JSON.parse(String(parts.find((row) => row.call_id === callId)?.data)) as {
        state: Record<string, unknown>;
      }
    ).state;
  expect(Object.keys(stateOf("call_read_1"))).toEqual(["status", "input", "content", "metadata"]);
  expect(stateOf("call_read_1").input).toEqual({ path: "/home/example/project/other.txt" });
  expect(stateOf("call_read_1").metadata).toEqual({ truncated: false });
  expect(stateOf("call_edit_1").metadata).toMatchObject({
    files: [{ file: "notes.txt", status: "modified" }],
    truncated: false,
  });
});

// The record's metadata is the tool's own (an edit's patch): a call renamed to another tool is another call, so
// it is rendered from the ATIF alone with the cut rule's word in the metadata's place (gaps `tool-output`), while
// the call with its tool unchanged keeps the metadata.
test("a call renamed to another tool drops the record's metadata for the cut rule's own, its state keys in the store's order, and a call under its own tool keeps it", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-renamed-"));
  const source = join(root.path, "source");
  const target = join(root.path, "target");

  buildStore(source, fixture<SchemaFixture>("schema.json"), withPreview(fixture("session.json")));
  const document = await readStore(source);
  const [entry] = document.trajectory.trajectories;
  if (entry === undefined) throw new Error("the fixture has no trajectory");

  const steps = entry.steps.map((step) =>
    step.actions === undefined
      ? step
      : {
          ...step,
          actions: step.actions.map((action) =>
            action.action_id === "call_read_1" ? { ...action, name: "glob" } : action,
          ),
        },
  );
  const renamed = {
    blobs: document.blobs,
    trajectory: { ...document.trajectory, trajectories: [{ ...entry, steps }] },
  };
  const files = await write(renamed, PROFILE, placedAt(target, WORKSPACE));
  const parts = tableRows(files.paths[0] ?? "", "session_part", "message_id, ordinal");
  const dataOf = (callId: string) =>
    JSON.parse(String(parts.find((row) => row.call_id === callId)?.data)) as {
      name: string;
      state: Record<string, unknown>;
    };
  expect(dataOf("call_read_1").name).toBe("glob");
  expect(Object.keys(dataOf("call_read_1").state)).toEqual([
    "status",
    "input",
    "content",
    "metadata",
  ]);
  expect(dataOf("call_read_1").state.metadata).toEqual({ truncated: false });
  expect(dataOf("call_edit_1").state.metadata).toMatchObject({
    files: [{ file: "notes.txt", status: "modified" }],
    truncated: false,
  });
});

test("a call recorded running that now carries an output is stored completed", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-running-"));

  const steps = FRESH_TRAJECTORY.trajectories[0]?.steps ?? [];
  const running = updateInUnsafe(steps, [1, "actions"], (actions: readonly Action[]) =>
    actions.map((action) => ({
      ...action,
      extensions: {
        [VERBATIM_EXTENSION_NAMESPACE]: {
          record: toolRecord(action, {
            status: "running",
            input: action.arguments ?? {},
            metadata: {},
          }),
        },
      },
    })),
  ) as Step[];
  const document: SessionDocument = {
    blobs: FRESH.blobs,
    trajectory: {
      ...FRESH_TRAJECTORY,
      trajectories: FRESH_TRAJECTORY.trajectories.map((entry) => ({ ...entry, steps: running })),
    },
  };
  const files = await write(document, PROFILE, placedAt(home.path, WORKSPACE));
  const row = tableRows(files.paths[0] ?? "", "session_part", "message_id, ordinal").find(
    (part) => part.call_id === "call_shell_1",
  );
  const data = JSON.parse(String(row?.data)) as { state: { status: string; content?: unknown } };
  expect(data.state.status).toBe("completed");
  expect(data.state.content).toEqual([{ type: "text", text: "hi" }]);
});

// A step with no start time takes the session's creation for its row and its data alike: one time, from one
// source, so the row never says one instant while its data says the epoch.
test("a step without a start time takes the session's creation for the row and the data in it", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-no-start-"));

  const steps = FRESH_TRAJECTORY.trajectories[0]?.steps ?? [];
  const edited = steps.map((step, index) => (index > 1 ? step : omit(step, ["start_time"])));
  const document: SessionDocument = {
    blobs: FRESH.blobs,
    trajectory: {
      ...FRESH_TRAJECTORY,
      trajectories: FRESH_TRAJECTORY.trajectories.map((entry) => ({ ...entry, steps: edited })),
    },
  };
  const files = await write(document, PROFILE, placedAt(home.path, WORKSPACE));
  const session = tableRows(files.paths[0] ?? "", "session_v2", "id")[0];
  const rows = tableRows(files.paths[0] ?? "", "session_message", "seq");
  for (const row of rows.slice(0, 2)) {
    const data = JSON.parse(String(row.data)) as { time: { created: number } };
    expect([row.type, row.time_created, data.time.created]).toEqual([
      row.type,
      session?.time_created,
      session?.time_created,
    ]);
  }
});

// A completed compaction row's model, credential, and native data are that state's alone (2.7.0): a step edited
// into a failed or a running compaction takes none of them along, while the row's metadata comes back in any state.
test("a completed compaction edited into a failed one keeps the row's metadata and none of the completed-only fields, and its record restated running is refused while it keeps them", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-compaction-state-"));
  const source = join(root.path, "source");

  const rows = withRows((row) =>
    row.id === "msg_example0000000000000000c1"
      ? { ...row, data: { ...dataOf(row), credentialID: "cred_1", native: { cache: "x" } } }
      : row,
  );
  buildStore(source, fixture<SchemaFixture>("schema.json"), rows);
  const document = await readStore(source);
  const [entry] = document.trajectory.trajectories;
  if (entry === undefined) throw new Error("the fixture has no trajectory");

  const at = entry.steps.findIndex((step) => step.compaction?.summary !== undefined);
  const completed = entry.steps[at];
  if (completed === undefined) throw new Error("the fixture has no completed compaction");

  const payload = completed.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {};
  const record = (payload.record ?? {}) as JsonObject;
  expect(record).toMatchObject({ credentialID: "cred_1", native: { cache: "x" } });
  const edited = (step: Step, name: string) =>
    write(
      {
        blobs: document.blobs,
        trajectory: {
          ...document.trajectory,
          trajectories: [{ ...entry, steps: setInUnsafe(entry.steps, [at], step) }],
        },
      },
      PROFILE,
      placedAt(join(root.path, name), WORKSPACE),
    );
  const written = async (step: Step, name: string): Promise<Record<string, unknown>> => {
    const made = await edited(step, name);
    const row = tableRows(made.paths[0] ?? "", "session_message", "seq").find(
      (candidate) => candidate.id === "msg_example0000000000000000c1",
    );

    return JSON.parse(String(row?.data)) as Record<string, unknown>;
  };

  const { compaction, ...rest } = completed;
  const failed = await written(
    {
      ...rest,
      compaction: { trigger: compaction?.trigger ?? "auto" },
      error: { code: "compaction.failed", message: "off template" },
    },
    "failed",
  );
  expect(Object.keys(failed)).toEqual([
    "metadata",
    "time",
    "status",
    "reason",
    "error",
    "cost",
    "tokens",
  ]);
  expect(failed.status).toBe("failed");

  // A completed record restated as running keeps keys the running state has no place for (its model,
  // credential, native data, and usage), so it is off the reader's shape and refused whole before anything
  // renders; cut to the running state's keys, it writes as a running row.
  const unmetered = omit(completed, ["metrics"]);
  const restated = (own: JsonObject): Step => ({
    ...unmetered,
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { ...payload, record: own } },
  });
  const refused = await edited(restated({ ...record, status: "running" }), "restated").then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(refusedPaths(refused)).toEqual([`steps[${at}].extensions`]);
  const bare = omit(record, ["model", "credentialID", "native", "cost", "tokens"]);
  const running = await written(restated({ ...bare, status: "running" }), "running");
  expect(Object.keys(running)).toEqual(["metadata", "time", "status", "reason", "summary"]);
});

// A model's variant is the record's for the model it read (the harness writes none of its own): a step moved to
// another model takes no stale variant along, while a step still on its model keeps it.
test("a step moved to another model drops the record's variant, and one still on its model keeps it", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-variant-"));
  const source = join(root.path, "source");
  const target = join(root.path, "target");

  buildStore(source, fixture<SchemaFixture>("schema.json"), fixture<RowsFixture>("session.json"));
  const document = await readStore(source);
  const [entry] = document.trajectory.trajectories;
  if (entry === undefined) throw new Error("the fixture has no trajectory");

  const steps = setInUnsafe(entry.steps, [1, "model", "name"], "other-model") as Step[];
  const files = await write(
    {
      blobs: document.blobs,
      trajectory: { ...document.trajectory, trajectories: [{ ...entry, steps }] },
    },
    PROFILE,
    placedAt(target, WORKSPACE),
  );
  const rows = tableRows(files.paths[0] ?? "", "session_message", "seq");
  const modelOf = (id: string): unknown =>
    (JSON.parse(String(rows.find((row) => row.id === id)?.data)) as { model: unknown }).model;
  expect(modelOf("msg_example0000000000000000a1")).toEqual({
    id: "other-model",
    providerID: "anthropic",
  });
  expect(modelOf("msg_example0000000000000000a2")).toEqual({
    id: "example-model",
    providerID: "anthropic",
    variant: "default",
  });
});

function editAgentModel(document: SessionDocument, name: string): SessionDocument {
  const [entry, ...rest] = document.trajectory.trajectories;
  if (entry === undefined) throw new Error("the fixture has no trajectory");

  return {
    ...document,
    trajectory: {
      ...document.trajectory,
      trajectories: [
        {
          ...entry,
          trajectory: {
            ...entry.trajectory,
            agent: {
              ...entry.trajectory.agent,
              model: { ...(entry.trajectory.agent.model ?? {}), name },
            },
          },
        },
        ...rest,
      ],
    },
  };
}

const editText = (step: Step): Step =>
  updateInUnsafe(step, ["content", 0, "text"], (text: string) => `${text} (edited)`);

const renameCall =
  (id: string) =>
  (step: Step): Step => ({
    ...step,
    actions: (step.actions ?? []).map((action) =>
      action.action_id === id ? { ...action, name: `${action.name}-renamed` } : action,
    ),
  });

// One of 2.7.0's optional row keys: where the fixture row gets it (`seed`), the edit that changes the value the
// store binds it to (`change`), the keys the row names (each asserted), and whether they go with that change
// (`bound`) or ride on any edit.
interface OwnKey {
  readonly name: string;
  readonly seed: (rows: RowsFixture) => RowsFixture;
  readonly change: (document: SessionDocument) => SessionDocument;
  readonly table: string;
  readonly pick: (row: Record<string, unknown>) => boolean;
  readonly keys: readonly (readonly string[])[];
  readonly bound: boolean;
  /** What a bound key reads on the rendered row in the seeded value's place, by the key's dotted path, where the writer's own rule fills it: the cut rule's word on a rendered call's metadata (gaps `tool-output`); a key absent here reads nothing. */
  readonly rendered?: Readonly<Record<string, unknown>>;
}

function seedPart(
  pick: (row: Record<string, unknown>) => boolean,
  patch: (data: Record<string, unknown>) => Record<string, unknown>,
) {
  return (rows: RowsFixture): RowsFixture =>
    withRows(
      (row) => row,
      (row) => (pick(row) ? { ...row, data: patch(dataOf(row)) } : row),
      rows,
    );
}

const partRow = (id: string, ordinal: number) => (row: Record<string, unknown>) =>
  row.message_id === id && row.ordinal === ordinal;

// The fixture's attachment with the keys the store binds to its identity, and the edits of that identity (its
// name, its mime) each of which must take them along.
const describedAttachment = seedMessage(U2, (data) => ({
  ...data,
  files: (data.files as Record<string, unknown>[]).map((file) => ({
    ...file,
    description: "a dot",
    mention: { start: 0, end: 8, text: "@dot.png" },
  })),
}));

const ATTACHMENT_EDITS: readonly [
  name: string,
  source: { filename?: string; media_type?: string },
][] = [
  ["a renamed attachment", { filename: "other.png" }],
  ["a changed mime", { media_type: "image/jpeg" }],
];

const OWN_KEYS: readonly OwnKey[] = [
  {
    name: "a user row's metadata rides on an edited text",
    seed: seedMessage(U2, (data) => ({ metadata: { origin: "test" }, ...data })),
    change: (document) => editStep(document, stepWithId(U2), editText),
    table: "session_message",
    pick: messageRow(U2),
    keys: [["metadata"]],
    bound: false,
  },
  {
    name: "a user row's agents and skills ride on an edited text",
    seed: seedMessage(U2, (data) => ({
      ...data,
      agents: [{ name: "build" }],
      skills: [{ id: "note", name: "note" }],
    })),
    change: (document) => editStep(document, stepWithId(U2), editText),
    table: "session_message",
    pick: messageRow(U2),
    keys: [["agents"], ["skills"]],
    bound: false,
  },
  ...ATTACHMENT_EDITS.map(
    ([name, source]): OwnKey => ({
      name: `an attachment's description and mention go with ${name}`,
      seed: describedAttachment,
      change: (document) =>
        editStep(document, stepWithId(U2), (step) => ({
          ...step,
          content: (step.content ?? []).map((part) =>
            part.type === "image" ? { ...part, source: { ...part.source, ...source } } : part,
          ),
        })),
      table: "session_message",
      pick: messageRow(U2),
      keys: [
        ["files", "0", "description"],
        ["files", "0", "mention"],
      ],
      bound: true,
    }),
  ),
  {
    name: "an assistant row's credential, native data, snapshot, and retry go with an edited text part",
    seed: seedMessage(A1, (data) => ({
      ...data,
      credentialID: "cred_1",
      native: { block: "none" },
      snapshot: { start: "snap_1" },
      retry: { attempt: 1, at: 1, error: { type: "x", message: "m" } },
    })),
    change: (document) => editStep(document, stepWithId(A1), editText),
    table: "session_message",
    pick: messageRow(A1),
    keys: [["credentialID"], ["native"], ["snapshot"], ["retry"]],
    bound: true,
  },
  {
    name: "an assistant row's metadata rides on an edited text part",
    seed: seedMessage(A1, (data) => ({ metadata: { origin: "test" }, ...data })),
    change: (document) => editStep(document, stepWithId(A1), editText),
    table: "session_message",
    pick: messageRow(A1),
    keys: [["metadata"]],
    bound: false,
  },
  {
    name: "an assistant row's stream marks go with a moved start",
    seed: (rows) => rows,
    change: (document) =>
      editStep(document, stepWithId(A1), (step) => ({
        ...step,
        start_time: "2025-01-15T10:00:02.250Z",
      })),
    table: "session_message",
    pick: messageRow(A1),
    keys: [
      ["time", "firstToken"],
      ["time", "streamed"],
    ],
    bound: true,
  },
  {
    name: "an assistant row's credential, native data, snapshot, and retry go with a model edited to another variant alone",
    seed: seedMessage(A1, (data) => ({
      ...data,
      credentialID: "cred_1",
      native: { block: "none" },
      snapshot: { start: "snap_1" },
      retry: { attempt: 1, at: 1, error: { type: "x", message: "m" } },
    })),
    change: (document) =>
      editStep(document, stepWithId(A1), (step) => ({
        ...step,
        model: { ...step.model, name: "example-model#high" },
      })),
    table: "session_message",
    pick: messageRow(A1),
    keys: [["credentialID"], ["native"], ["snapshot"], ["retry"]],
    bound: true,
  },
  {
    name: "an assistant row's model variant goes with a moved model",
    seed: (rows) => rows,
    change: (document) =>
      editStep(document, stepWithId(A1), (step) => ({
        ...step,
        model: { ...step.model, name: "other-model" },
      })),
    table: "session_message",
    pick: messageRow(A1),
    keys: [["model", "variant"]],
    bound: true,
  },
  {
    name: "a compaction's credential and native data go with an edited summary",
    seed: seedMessage(C1, (data) => ({
      ...data,
      credentialID: "cred_1",
      native: { messages: [] },
    })),
    change: (document) =>
      editStep(document, stepWithId(C1), (step) => ({
        ...step,
        compaction: { ...step.compaction, summary: "another summary" },
      })),
    table: "session_message",
    pick: messageRow(C1),
    keys: [["credentialID"], ["native"]],
    bound: true,
  },
  {
    name: "a compaction's metadata and model ride on an edited summary",
    seed: (rows) => rows,
    change: (document) =>
      editStep(document, stepWithId(C1), (step) => ({
        ...step,
        compaction: { ...step.compaction, summary: "another summary" },
      })),
    table: "session_message",
    pick: messageRow(C1),
    keys: [["metadata"], ["model"]],
    bound: false,
  },
  {
    name: "a tool part's native data goes with a renamed call",
    seed: seedPart(callRow("call_read_1"), (data) => ({ ...data, native: { id: "toolu_1" } })),
    change: (document) => editStep(document, stepWithId(A1), renameCall("call_read_1")),
    table: "session_part",
    pick: callRow("call_read_1"),
    keys: [["native"]],
    bound: true,
  },
  {
    name: "a tool state's metadata goes with a renamed call",
    seed: seedPart(callRow("call_read_1"), (data) => ({
      ...data,
      state: { ...(data.state as JsonObject), metadata: { preview: "teh note", truncated: false } }, // typos: ignore
    })),
    change: (document) => editStep(document, stepWithId(A1), renameCall("call_read_1")),
    table: "session_part",
    pick: callRow("call_read_1"),
    keys: [["state", "metadata"]],
    bound: true,
    rendered: { "state.metadata": { truncated: false } },
  },
  {
    name: "a tool part's native data and state metadata go with a changed call id",
    seed: seedPart(callRow("call_read_1"), (data) => ({
      ...data,
      native: { id: "toolu_1" },
      state: { ...(data.state as JsonObject), metadata: { preview: "teh note", truncated: false } }, // typos: ignore
    })),
    change: (document) =>
      editStep(document, stepWithId(A1), (step) => ({
        ...step,
        content: (step.content ?? []).map((part) =>
          part.type === "action" && part.action_id === "call_read_1"
            ? { ...part, action_id: "call_other" }
            : part,
        ),
        actions: (step.actions ?? []).map((action) =>
          action.action_id === "call_read_1" ? { ...action, action_id: "call_other" } : action,
        ),
      })),
    table: "session_part",
    pick: partRow(A1, 1),
    keys: [["native"], ["state", "metadata"]],
    bound: true,
    rendered: { "state.metadata": { truncated: false } },
  },
];

// The law behind every optional key of 2.7.0's rows: an unchanged row comes back byte for byte, key order included,
// and a key the store binds to a value goes with that value's edit while an annotation it binds to nothing rides on
// any edit. One unchanged and one changed case per key.
test.each(OWN_KEYS.map((own) => [own.name, own] as const))("%s", async (_name, own) => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-own-key-"));

  const rows = own.seed(fixture<RowsFixture>("session.json"));
  const unchanged = await rewritten(rows, join(root.path, "unchanged"));
  expectSameRows(unchanged.source, unchanged.target);
  const changed = await rewritten(rows, join(root.path, "changed"), own.change);
  for (const key of own.keys) {
    const seeded = getInUnsafe(writtenData(unchanged.source, own.table, own.pick), key);
    expect(seeded, `the seed must put ${key.join(".")} on the row`).toBeDefined();
    const written = getInUnsafe(writtenData(changed.target, own.table, own.pick), key);
    if (own.bound) {
      expect(written, key.join(".")).toEqual(own.rendered?.[key.join(".")]);
    } else {
      expect(written, key.join(".")).toEqual(seeded);
    }
  }
});

// The paths the writer refused on a document, and the store the shared drop wrote without them.
async function writtenLessNamed(
  document: SessionDocument,
  root: string,
): Promise<{ readonly named: string[]; readonly target: string }> {
  const { written, dropped } = await writeLessRefused(
    harness,
    document,
    PROFILE,
    placedAt(join(root, "target"), WORKSPACE),
    async () => new Map(),
  );

  return { named: dropped.map((field) => field.path), target: written.paths[0] ?? "" };
}

const A1_TEXT_NATIVE = fieldPath("steps", 1, "content", 0, ...RECORD_KEYS, "native");

// A text row's native replay data describes the text the row had (2.7.0 replays it beside the text on the same
// model and credential), so beside an edited text it would stand in for that text's: the walk names it by its path,
// as it names a reasoning part's, and the row less it writes the text alone while an unchanged text keeps its own.
test("an edited text part's native data is refused by its path, and the row less it writes while an unchanged text keeps its own", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-text-native-"));
  const seeded = seedPart(
    (row) => row.type === "text",
    (data) => ({ ...data, native: { signature: `sig-${String(data.text).length}` } }),
  )(fixture<RowsFixture>("session.json"));
  const edited = editStep(await fixtureDocument(seeded), stepWithId(A1), editText);
  const { named, target } = await writtenLessNamed(edited, root.path);
  expect(named).toEqual([A1_TEXT_NATIVE]);
  expect(writtenData(target, "session_part", partRow(A1, 0))).toEqual({
    type: "text",
    text: "Reading it. (edited)",
  });
  expect(writtenData(target, "session_part", partRow(A3, 0))).toEqual({
    type: "text",
    text: "The typo is fixed.",
    native: { signature: "sig-18" },
  });
});

// The writer joins a retained record to its part by identity, never by position: the surviving attachment keeps its
// own description after its neighbour is deleted, an edited text writes without the native data the walk named,
// and a renamed call drops its native data while the call left alone keeps its own.
test("a deleted neighbour's record never stands in: the surviving attachment, an edited text, and a renamed call each carry their own keys alone", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-identity-"));

  const rows = withRows(
    (row) => {
      if (row.id !== U2) return row;

      const data = dataOf(row);
      const [first] = data.files as Record<string, unknown>[];

      return {
        ...row,
        data: {
          ...data,
          files: [
            { ...first, description: "first" },
            {
              ...first,
              data: SECOND_PIXEL,
              name: "second.png",
              description: "second",
              mention: { start: 0, end: 11, text: "@second.png" },
            },
          ],
        },
      };
    },
    (row) => {
      const data = dataOf(row);
      if (row.message_id === A1 && row.ordinal === 0) {
        return { ...row, data: { ...data, native: { signature: "abc" } } };
      }
      if (row.call_id === "call_edit_1" || row.call_id === "call_read_1") {
        return { ...row, data: { ...data, native: { provider: row.call_id } } };
      }

      return row;
    },
  );
  const edited = (document: SessionDocument): SessionDocument => {
    const firstImageGone = editStep(document, stepWithId(U2), (step) => {
      const images = (step.content ?? []).filter((part) => part.type === "image");

      return {
        ...step,
        content: (step.content ?? []).filter((part) => part !== images[0]),
      };
    });
    const textEdited = editStep(firstImageGone, stepWithId(A1), editText);

    return editStep(
      textEdited,
      stepWithId("msg_example0000000000000000a2"),
      renameCall("call_edit_1"),
    );
  };
  // The edited text's native is the one key named: the deleted attachment's record and the renamed call's go
  // by identity, nothing standing in for them.
  const { named, target } = await writtenLessNamed(edited(await fixtureDocument(rows)), root.path);
  expect(named).toEqual([A1_TEXT_NATIVE]);
  const files = writtenData(target, "session_message", messageRow(U2)).files as Record<
    string,
    unknown
  >[];
  expect(files.map((file) => [file.name, file.description, file.mention])).toEqual([
    ["second.png", "second", { start: 0, end: 11, text: "@second.png" }],
  ]);
  const text = writtenData(target, "session_part", partRow(A1, 0));
  expect(text.text).toEndWith(" (edited)");
  expect("native" in text).toBe(false);
  expect("native" in writtenData(target, "session_part", callRow("call_edit_1"))).toBe(false);
  expect(writtenData(target, "session_part", callRow("call_read_1")).native).toEqual({
    provider: "call_read_1",
  });
});

// The session row's model carries a variant (2.7.0) the agent's model has no field for: it comes back while the
// agent's model is the one the row read, and goes with a moved model.
test("a session's model variant rides while the agent's model is the row's, and goes with a moved model", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-session-variant-"));

  const rows = fixture<RowsFixture>("session.json");
  const sessions = (rows.session_v2 ?? []).map((row) => {
    if (row.parent_id !== null) return row;

    const model = JSON.parse(String(row.model)) as JsonObject;

    return { ...row, model: JSON.stringify({ ...model, variant: "high" }) };
  });
  const seeded = { ...rows, session_v2: sessions };
  const unchanged = await rewritten(seeded, join(root.path, "unchanged"));
  expectSameRows(unchanged.source, unchanged.target);
  const moved = await rewritten(seeded, join(root.path, "moved"), (document) =>
    editAgentModel(document, "other-model"),
  );
  const model = writtenData(moved.target, "session_v2", (row) => row.parent_id === null);
  expect(model).toEqual({ id: "other-model", providerID: model.providerID });

  // An agent model named with a `#variant` suffix, as a selection spells one, writes the column split: the bare id
  // under `id`, the row's key the harness reads, and the suffix under `variant`; before this the whole string went
  // under `id`, which no row of the harness's listing matched.
  const suffixed = await rewritten(seeded, join(root.path, "suffixed"), (document) =>
    editAgentModel(document, "claude-opus-5#high"),
  );
  const column = writtenData(suffixed.target, "session_v2", (row) => row.parent_id === null);
  expect(column).toEqual({ id: "claude-opus-5", providerID: model.providerID, variant: "high" });

  // An edit of the suffix alone, the id kept, is the edit: the record's `high` gives way to the name's `low`.
  const lowered = await rewritten(seeded, join(root.path, "lowered"), (document) =>
    editAgentModel(document, "example-model#low"),
  );
  expect(writtenData(lowered.target, "session_v2", (row) => row.parent_id === null)).toEqual({
    id: "example-model",
    providerID: model.providerID,
    variant: "low",
  });

  // A null column stays null for the agent's model as the reader filled it in, the newest response's bare id, and
  // is set once that name carries a suffix the response lacks, since a null column would lose the variant.
  const nulled = {
    ...rows,
    session_v2: (rows.session_v2 ?? []).map((row) =>
      row.parent_id === null ? { ...row, model: null } : row,
    ),
  };
  const kept = await rewritten(nulled, join(root.path, "kept-null"));
  expect(
    tableRows(kept.target, "session_v2", "id").find((row) => row.parent_id === null)?.model,
  ).toBeNull();
  const named = await rewritten(nulled, join(root.path, "named"), (document) =>
    editAgentModel(document, "example-model#high"),
  );
  expect(writtenData(named.target, "session_v2", (row) => row.parent_id === null)).toEqual({
    id: "example-model",
    providerID: model.providerID,
    variant: "high",
  });
});

// A call with neither a start time nor a record takes its part row's creation, the message's when the row has
// none either: the part's data and the row agree.
test("a call with no start and no record is created with its part row, at the message's time", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-call-time-"));

  buildStore(
    join(root.path, "source"),
    fixture<SchemaFixture>("schema.json"),
    fixture<RowsFixture>("session.json"),
  );
  const document = await readStore(join(root.path, "source"));
  const timeless = editStep(document, stepWithId(A1), (step) => ({
    ...step,
    actions: (step.actions ?? []).map((action) =>
      omit(action, ["start_time", "end_time", "extensions"]),
    ),
  }));
  const files = await write(timeless, PROFILE, placedAt(join(root.path, "target"), WORKSPACE));
  const part = tableRows(files.paths[0] ?? "", "session_part", "message_id, ordinal").find(
    (row) => row.call_id === "call_read_1",
  );
  const message = tableRows(files.paths[0] ?? "", "session_message", "seq").find(
    (row) => row.id === A1,
  );
  const data = JSON.parse(String(part?.data)) as { time: { created: number } };
  expect(data.time.created).toBe(Number(message?.time_created));
  expect(Number(part?.time_created)).toBe(Number(message?.time_created));
});

// A message is unchanged only when its parts are the ones its rows had, in their order: two parts swapped is a
// changed response, so the keys the store binds to the response go, and the part rows take the new order.
test("swapping a message's parts is a change: the response's bound keys go and the rows take the new order", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-swapped-parts-"));

  const rows = seedMessage(A1, (data) => ({ ...data, credentialID: "cred_1" }))(
    fixture<RowsFixture>("session.json"),
  );
  const { target } = await rewritten(rows, root.path, (document) =>
    editStep(document, stepWithId(A1), (step) => ({
      ...step,
      content: [...(step.content ?? [])].reverse(),
    })),
  );
  expect("credentialID" in writtenData(target, "session_message", messageRow(A1))).toBe(false);
  const parts = tableRows(target, "session_part", "message_id, ordinal").filter(
    (row) => row.message_id === A1,
  );
  expect(parts.map((row) => [row.ordinal, row.type])).toEqual([
    [0, "tool"],
    [1, "text"],
  ]);
});

// A row of a kind the reader has no part for (a reasoning row, 2.7.0) is a data part whose payload is the row's;
// its native replay data describes the text the row had, so beside an edited text the walk refuses it by its path,
// as a text part's goes with its text, and the row unchanged comes back byte for byte.
test("a reasoning row's native replay data is refused beside an edited text, and rides on the text as read", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-reasoning-"));

  const rows = fixture<RowsFixture>("session.json");
  const reasoning = {
    message_id: A1,
    session_id: "ses_example000000000000000000root",
    ordinal: 2,
    type: "reasoning",
    call_id: null,
    time_created: 1736935203100,
    time_updated: 1736935203200,
    data: { type: "reasoning", text: "Weighing it.", native: { signature: "r1" } },
  };
  const seeded = { ...rows, session_part: [...(rows.session_part ?? []), reasoning] };
  const unchanged = await rewritten(seeded, join(root.path, "unchanged"));
  expectSameRows(unchanged.source, unchanged.target);

  const document = await readStore(join(root.path, "unchanged", "source"));
  const edited = editStep(document, stepWithId(A1), (step) => ({
    ...step,
    content: (step.content ?? []).map((part) =>
      part.type === "data" ? { ...part, data: { ...part.data, text: "Edited." } } : part,
    ),
  }));
  const named = refusedPaths(await refusalOf(edited, join(root.path, "refused")));
  expect(named).toEqual(["steps[1].content[2].data.native"]);
  const less = { ...edited, trajectory: withoutFields(edited.trajectory, named) };
  const files = await write(less, PROFILE, placedAt(join(root.path, "less"), WORKSPACE));
  expect(writtenData(files.paths[0] ?? "", "session_part", partRow(A1, 2))).toEqual({
    type: "reasoning",
    text: "Edited.",
  });
});

// 2.7.0 stamps a part row's update column apart from the completion mark in its data: an unchanged call keeps
// the column as recorded, and an edited end moves it.
test("an unchanged call keeps its row's update time apart from its completion mark, and an edited end moves it", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-part-updated-"));

  const rows = withRows(
    (row) => row,
    (row) => (row.call_id === "call_read_1" ? { ...row, time_updated: 1736935203250 } : row),
  );
  const unchanged = await rewritten(rows, join(root.path, "unchanged"));
  expectSameRows(unchanged.source, unchanged.target);
  const moved = await rewritten(rows, join(root.path, "moved"), (document) =>
    editStep(document, stepWithId(A1), (step) => ({
      ...step,
      actions: (step.actions ?? []).map((action) =>
        action.action_id === "call_read_1"
          ? { ...action, end_time: "2025-01-15T10:00:03.500Z" }
          : action,
      ),
    })),
  );
  const part = tableRows(moved.target, "session_part", "message_id, ordinal").find(
    (row) => row.call_id === "call_read_1",
  );
  expect(part?.time_updated).toBe(1736935203500);
});

// A user row is unchanged by its time as the other rows are: an edited start renders the row in the writer's
// order, and an unchanged row keeps the store's, whatever it was.
test("a user row keeps the store's key order unchanged and takes the writer's on an edited start", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-user-order-"));

  const rows = seedMessage(U2, (data) => {
    const { time, text, ...rest } = data;

    return { text, time, ...rest };
  })(fixture<RowsFixture>("session.json"));
  const unchanged = await rewritten(rows, join(root.path, "unchanged"));
  expectSameRows(unchanged.source, unchanged.target);
  const changed = await rewritten(rows, join(root.path, "changed"), (document) =>
    editStep(document, stepWithId(U2), (step) => ({
      ...step,
      start_time: "2026-01-01T00:00:10.000Z",
    })),
  );
  expect(Object.keys(writtenData(changed.target, "session_message", messageRow(U2)))).toEqual([
    "time",
    "text",
    "files",
  ]);
});

const CHILD_SESSION = "ses_example00000000000000000child";
const CHILD_A = "msg_example00000000000000child2";

// 2.7.0 writes a message's items into the row's own `content` with part rows off, and keeps such rows from older
// stores: an unchanged row comes back as it was, items inline and no part rows; an edited one takes part rows and
// an empty `content`, as the harness writes a new message.
test("an assistant row holding its content inline comes back as read, and takes part rows once edited", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-inline-"));

  const fixtureRows = fixture<RowsFixture>("session.json");
  const inline = (fixtureRows.session_part ?? [])
    .filter((row) => row.message_id === A1)
    .map(dataOf);
  const rows: RowsFixture = {
    ...fixtureRows,
    session_message: (fixtureRows.session_message ?? []).map((row) =>
      row.id === A1 ? { ...row, data: { ...dataOf(row), content: inline } } : row,
    ),
    session_part: (fixtureRows.session_part ?? []).filter((row) => row.message_id !== A1),
  };
  const unchanged = await rewritten(rows, join(root.path, "unchanged"));
  expectSameRows(unchanged.source, unchanged.target);
  const changed = await rewritten(rows, join(root.path, "changed"), (document) =>
    editStep(document, stepWithId(A1), editText),
  );
  const message = writtenData(changed.target, "session_message", messageRow(A1));
  expect(message.content).toEqual([]);
  const parts = tableRows(changed.target, "session_part", "message_id, ordinal").filter(
    (row) => row.message_id === A1,
  );
  expect(parts.map((row) => row.ordinal)).toEqual([0, 1]);
  expect(JSON.parse(String(parts[0]?.data))).toEqual({
    type: "text",
    text: "Reading it. (edited)",
  });
  const back = await readStore(join(root.path, "changed", "target"));
  const step = back.trajectory.trajectories[0]?.steps.find(stepWithId(A1));
  expect(step?.content?.[0]).toMatchObject({ type: "text", text: "Reading it. (edited)" });
  expect(step?.actions?.map((action) => action.action_id)).toEqual(["call_read_1"]);

  // A call's times are part of its identity: an edited start takes the message off its inline content, the
  // part row carries the new time, and it reads back edited.
  const started = "2025-01-15T09:20:02.900Z";
  const timed = await rewritten(rows, join(root.path, "timed"), (document) =>
    editStep(document, stepWithId(A1), (edited) => ({
      ...edited,
      actions: (edited.actions ?? []).map((action) => ({ ...action, start_time: started })),
    })),
  );
  const call = tableRows(timed.target, "session_part", "message_id, ordinal").find(
    (row) => row.call_id === "call_read_1",
  );
  expect((JSON.parse(String(call?.data)) as { time: { ran: number } }).time.ran).toBe(
    Date.parse(started),
  );
  const timedBack = await readStore(join(root.path, "timed", "target"));
  const timedStep = timedBack.trajectory.trajectories[0]?.steps.find(stepWithId(A1));
  expect(timedStep?.actions?.[0]?.start_time).toBe(started);
});

// A forked session's usage columns start at zero while its copied messages carry their usage (2.7.0 projector),
// so the columns are no sum of the steps: they come back as read, moved by what a step's usage changed, a
// deleted step's usage coming off, and never below zero.
test("a session's usage columns come back as read, moved by what the steps' usage changed, never below zero", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-fork-usage-"));

  const rows: RowsFixture = {
    ...fixture<RowsFixture>("session.json"),
    session_v2: (fixture<RowsFixture>("session.json").session_v2 ?? []).map((row) =>
      row.id === CHILD_SESSION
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
    ),
  };
  const unchanged = await rewritten(rows, join(root.path, "unchanged"));
  expectSameRows(unchanged.source, unchanged.target);
  const shiftInput =
    (by: number) =>
    (document: SessionDocument): SessionDocument => ({
      ...document,
      trajectory: {
        ...document.trajectory,
        trajectories: document.trajectory.trajectories.map((entry) =>
          entry.trajectory_id === CHILD_SESSION
            ? {
                ...entry,
                steps: entry.steps.map((step) =>
                  verbatimExtension("step", step)?.record.id === CHILD_A
                    ? {
                        ...step,
                        metrics: {
                          ...step.metrics,
                          input_tokens: (step.metrics?.input_tokens ?? 0) + by,
                        },
                      }
                    : step,
                ),
              }
            : entry,
        ),
      },
    });
  const usageOf = (target: string, session: string): unknown[] => {
    const row = tableRows(target, "session_v2", "id").find((entry) => entry.id === session);

    return [row?.tokens_input, row?.tokens_output, row?.tokens_cache_read, row?.cost];
  };
  const changed = await rewritten(rows, join(root.path, "changed"), shiftInput(10));
  expect(usageOf(changed.target, CHILD_SESSION)).toEqual([10, 0, 0, 0]);
  // The fork's columns stand at zero: an edit down of its copied usage stops there.
  const floored = await rewritten(rows, join(root.path, "floored"), shiftInput(-10));
  expect(usageOf(floored.target, CHILD_SESSION)).toEqual([0, 0, 0, 0]);
  // A deleted step's usage comes off: the fork's one step leaves its zeros, the root's a2 its own counts.
  const withoutStep =
    (id: string) =>
    (document: SessionDocument): SessionDocument => ({
      ...document,
      trajectory: {
        ...document.trajectory,
        trajectories: document.trajectory.trajectories.map((entry) => ({
          ...entry,
          steps: entry.steps.filter((step) => verbatimExtension("step", step)?.record.id !== id),
        })),
      },
    });
  const forkless = await rewritten(rows, join(root.path, "forkless"), withoutStep(CHILD_A));
  expect(usageOf(forkless.target, CHILD_SESSION)).toEqual([0, 0, 0, 0]);
  const rootless = await rewritten(
    rows,
    join(root.path, "rootless"),
    withoutStep("msg_example0000000000000000a2"),
  );
  // The root read 5380 input, 130 output, and 300 cache-read tokens; a2 carried 1100, 25, and 200 of them.
  expect(usageOf(rootless.target, "ses_example000000000000000000root")).toEqual([
    4280, 105, 100, 0,
  ]);
});

// The reader keeps the digest of the bytes a media reference resolved to beside the reference, so once the
// reference is dropped the entry still names its attachment: new bytes under the same mime and name take no
// description or mention of the old.
test("an attachment's record is matched by its bytes once its media reference is dropped, never by mime and name alone", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-media-identity-"));

  const rows = mediaRows((file) => ({ ...file, description: "a dot", mention: MENTION }));
  const home = join(root.path, "source");
  withBlob(buildStore(home, fixture<SchemaFixture>("schema.json"), rows));
  const document = await readStore(home);
  const named = refusedPaths(await refusalOf(document, join(root.path, "refused")));
  const less = { ...document, trajectory: withoutFields(document.trajectory, named) };
  const other = new Uint8Array(Buffer.from(PIXEL, "base64"));
  const swapped = editStep(less, stepWithId(U2), (step) => ({
    ...step,
    content: (step.content ?? []).map((part) =>
      part.type === "image"
        ? {
            ...part,
            source: { ...part.source, digest: sha256Urn(other), size_bytes: other.byteLength },
          }
        : part,
    ),
  }));
  const files = await write(
    { ...swapped, blobs: new Map([...less.blobs, [sha256Urn(other), other]]) },
    PROFILE,
    placedAt(join(root.path, "swapped"), WORKSPACE),
  );
  const [written] = writtenData(files.paths[0] ?? "", "session_message", messageRow(U2))
    .files as Record<string, unknown>[];
  expect(written).toEqual({
    data: PIXEL,
    mime: "image/png",
    source: { type: "inline" },
    name: "dot.png",
  });
});

// 2.7.0 stores a model-switched message when a session is resumed under another model (the pin a run passes); the
// reader keeps it as a turn row on the step before it, with no step of its own, and the writer gives it back as
// read, so a moved store reads and rides.
test("a model-switched row a moved resume stored reads back, rides on the step before it, and rewrites as read", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-switched-"));
  const rows = fixture<RowsFixture>("session.json");
  const switched = switchedRow("ses_example000000000000000000root", 29);
  const { source, target } = await rewritten(seededRows(switched, U2), root.path);
  expectSameRows(source, target);

  const document = await readStore(join(root.path, "source"));
  const steps = document.trajectory.trajectories[0]?.steps ?? [];
  const holds = (step: Step): boolean =>
    (
      (getInUnsafe(step, ["extensions", NS, "record", "idle"]) as JsonObject[] | undefined) ?? []
    ).some((row) => row.type === "model-switched");
  // The row rides on the response before the second prompt, the step the harness wrote it after.
  const secondPrompt = steps.findIndex((step, index) => step.source === "user" && index > 0);
  expect(steps.map(holds).indexOf(true)).toBe(secondPrompt - 1);
  expect(steps.filter(holds)).toHaveLength(1);
  expect(steps.filter((step) => step.source === "user")).toHaveLength(
    (rows.session_message ?? []).filter(
      (row) => row.type === "user" && row.session_id === switched.session_id,
    ).length,
  );
});

const U1 = "msg_example0000000000000000u1";
const isSwitch = (row: JsonObject): boolean => row.type === "model-switched";

// The fixture's rows with `switched` seeded before the message `before`.
function seededRows(switched: Record<string, unknown>, before: string): RowsFixture {
  const rows = fixture<RowsFixture>("session.json");

  return {
    ...rows,
    session_message: (rows.session_message ?? []).flatMap((row) =>
      row.id === before ? [switched, row] : [row],
    ),
  };
}

/** The switch row as the reader keeps it: its holder step (-1 for the header's leading rows), its position among the holder's idle rows, and the row. */
interface RetainedSwitch {
  readonly holder: number;
  readonly position: number;
  readonly row: JsonObject | undefined;
}

/** One store's three readings: the switch row retained, the source database, and the write as attemptAsync's tuple (the refusal and null, or null and the files written). */
interface SwitchedRoundTrip {
  readonly retained: RetainedSwitch;
  readonly source: string;
  readonly write: [unknown, null] | [null, Awaited<ReturnType<typeof write>>];
}

// The store seeded with `planted` before the message `before`, built once, read, and written again.
async function switchedRoundTrip(
  home: string,
  planted: Record<string, unknown>,
  before: string,
): Promise<SwitchedRoundTrip> {
  const source = buildStore(
    join(home, "source"),
    fixture<SchemaFixture>("schema.json"),
    seededRows(planted, before),
  );
  const document = await readStore(join(home, "source"));
  const entry = document.trajectory.trajectories[0];
  const idleOf = (owner: unknown, key: string): JsonObject[] =>
    (getInUnsafe(owner, ["extensions", NS, "record", key]) as JsonObject[] | undefined) ?? [];
  const holder = (entry?.steps ?? []).findIndex((step) => idleOf(step, "idle").some(isSwitch));
  const held =
    holder === -1
      ? idleOf(entry?.trajectory, "leading_idle")
      : idleOf(entry?.steps[holder], "idle");
  const written = await attemptAsync(() =>
    write(document, PROFILE, placedAt(join(home, "target"), WORKSPACE)),
  );

  return {
    retained: { holder, position: held.findIndex(isSwitch), row: held.find(isSwitch) },
    source,
    write: written,
  };
}

// The seeded switched row, switching from `previous` to `model`.
function switchedTo(model: JsonObject, previous: JsonObject): Record<string, unknown> {
  const row = switchedRow("ses_example000000000000000000root", 29);

  return { ...row, data: { ...(row.data as JsonObject), model, previous } };
}

const PROBE = { id: "probe-model", providerID: "anthropic" };
const SWITCHED = switchedRow("ses_example000000000000000000root", 29);
// Each shape a model-switched row takes: a switch of provider or of model, which 2.7.0 replays as nothing, one
// within a model, its variant changed, kept, or a word 2.7.0 does not know, which it replays by the variants
// (`switched-variant`), and one from a null model column, which carries no `previous` (`moved-store`); the store
// holds each as read.
const SWITCHES = [
  { name: "a switch of provider", row: SWITCHED },
  {
    name: "a switch from a null model column, no previous",
    row: { ...SWITCHED, data: omit(dataOf(SWITCHED), ["previous"]) },
  },
  {
    name: "a switch of model under one provider",
    row: switchedTo(PROBE, { ...PROBE, id: "other-model" }),
  },
  {
    name: "a switch within one model, the variant changed",
    row: switchedTo({ ...PROBE, variant: "low" }, { ...PROBE, variant: "high" }),
  },
  {
    name: "a switch within one model, the variant kept",
    row: switchedTo({ ...PROBE, variant: "default" }, { ...PROBE, variant: "default" }),
  },
  {
    name: "a switch within one model, to a variant 2.7.0 does not know",
    row: switchedTo({ ...PROBE, variant: "turbo" }, PROBE),
  },
];

// Every shape of a model-switched row is a turn row: 2.7.0 replays a switch within one model by its variants
// (`switched-variant`), which the derive builds, so the reader keeps the row as planted on the step before it, the
// walk names nothing on it, and the writer gives it back byte for byte; before the second prompt and leading the
// session. One store per shape and place carries the three readings. A reader or a walk refusing the within-model
// shapes, as they once did, shows here.
test("every shape of a model-switched row reads back as planted on the step before it, is refused by neither the reader nor the walk, and rewrites as read", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-switches-"));
  const steps = (await fixtureDocument()).trajectory.trajectories[0]?.steps ?? [];
  const secondPrompt = steps.findIndex((step, index) => step.source === "user" && index > 0);
  const verdicts = [];
  const expected = [];
  const written: [string, string][] = [];
  for (const [i, { name, row }] of SWITCHES.entries()) {
    const leading = { ...row, seq: 4 };
    const onStep = await switchedRoundTrip(join(root.path, `step-${i}`), row, U2);
    const led = await switchedRoundTrip(join(root.path, `leading-${i}`), leading, U1);
    verdicts.push({
      name,
      holders: [onStep.retained.holder, led.retained.holder, led.retained.position],
      rows: [onStep.retained.row, led.retained.row],
      refused: [onStep.write[0], led.write[0]],
    });
    expected.push({
      name,
      holders: [secondPrompt - 1, -1, 0],
      rows: [turnRow(row), turnRow(leading)],
      refused: [null, null],
    });
    for (const built of [onStep, led]) {
      const [, files] = built.write;
      if (files !== null) written.push([built.source, files.paths[0] ?? ""]);
    }
  }
  expect(verdicts).toEqual(expected);
  expect(written).toHaveLength(SWITCHES.length * 2);
  for (const [source, target] of written) expectSameRows(source, target);
});
