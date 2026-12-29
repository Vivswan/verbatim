// The retained-record census (tests/harnesses/census/record-census.ts) over opencode's records: every object the
// retained records of three documents hold (the fixture's, the foreign document's as the store gives it back, and a
// hand-authored coverage document reaching every object the record schema declares that the other two do not),
// each given an extra key, an empty map in its place, and a value of another type, and the walk's first pass must
// name the mutation by the object's path, one above it, or the planted key's own, nothing on a second pass. The
// objects 2.6.7 leaves free are the exception, each with the mutations that are values there: the walk names
// nothing, and the record reads back with the planted value. Where the ATIF field is the truth (a call's input,
// the baseline its arguments are judged by; a data part's record, a copy of its data; an assistant row's inline
// list, replay data the parts' own records outrank), a planted value is named or comes back as the store's own.
// The three documents together reach every object the schema declares, so no declared object goes unmutated.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { getInUnsafe } from "@thi.ng/paths";
import {
  type AtifTrajectory,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/document/records.ts";
import {
  type FieldKey,
  fieldPath,
  type SessionDocument,
  trajectoryKeys,
} from "../../../../src/harnesses/contract/records.ts";
import { locate } from "../../../../src/harnesses/opencode/session/locate.ts";
import { read } from "../../../../src/harnesses/opencode/session/read.ts";
import { unsupportedFields } from "../../../../src/harnesses/opencode/session/unsupported.ts";
import { write } from "../../../../src/harnesses/opencode/session/write.ts";
import {
  RECORD_SCHEMA,
  type RecordKind,
} from "../../../../src/harnesses/opencode/store/record-schema.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../../src/shared/json.ts";
import { covered, objectPaths, RECORD_MUTATIONS, replacedAt } from "../../census/record-census.ts";
import { schemaObjects, uncoveredObjects } from "../../census/schema-objects.ts";
import { expectOnePass } from "../../contract/one-pass.ts";
import { foreignDocument, PIXEL, WORKSPACE } from "../harness/foreign.ts";
import {
  buildStore,
  fixture,
  fixtureDocument,
  type RowsFixture,
  type SchemaFixture,
  withReasoningRow,
} from "../harness/store.ts";

const PROFILE = fixture<Profile>("profile.json");
const EXTRA = "an extra key";
const EMPTY = "an empty map in place of the object";
const ANOTHER = "a value of another type in place of the object";
// The objects 2.6.7 leaves free, by the key they sit under, with the mutations that are values there: a row's
// metadata and native replay data (records of anything), a durable call's data (any JSON), and a snapshot whose
// keys are each optional.
const FREE: Readonly<Record<string, readonly string[]>> = {
  metadata: [EXTRA, EMPTY],
  native: [EXTRA, EMPTY],
  data: [EXTRA, EMPTY, ANOTHER],
  snapshot: [EMPTY],
};
// The object whose planted value is named or comes back as the store's own: a call's input, the baseline the
// action's arguments are judged by, so a planted input is a changed call, written from the arguments.
const OWN_ON_READ_BACK = "input";
// An assistant record's inline list: replay data the parts' own records outrank, so a planted value there is a
// changed response, the list emptied and the parts given rows from their own records.
const INLINE_LIST = "content";
const ROOT = "ses_example000000000000000000root";
const U1 = "msg_example0000000000000000u1";
const A3 = "msg_example0000000000000000a3";
const A4 = "msg_example0000000000000000a4";
const I1 = "msg_example0000000000000000i1";
const C1 = "msg_example0000000000000000c1";
const C2 = "msg_example0000000000000000c2";
const CHILD2 = "msg_example00000000000000child2";
const MENTION = { start: 0, end: 8, text: "@explore" };
// The error a provider leaves with what it said (2.6.7 session-error.ts), the one shape with a response body.
const OVERLOADED = {
  type: "overloaded",
  message: "retry",
  status: 529,
  response: { body: "busy" },
  retryAfterMs: 500,
};
// The identity a part's record carries, which the writer re-mints when a part takes a row: not part of the value.
const PART_IDENTITY = ["ordinal", "time_created", "time_updated", "inline"];
const KINDS: readonly RecordKind[] = [
  "session",
  "user",
  "assistant",
  "compaction",
  "text",
  "reasoning",
  "tool",
];
const OPENCODE = RECORD_SCHEMA.$id;
// The object nodes the record schema declares under its seven roots (the shared helper's enumeration).
const OBJECTS = schemaObjects({
  documents: { [OPENCODE]: RECORD_SCHEMA as unknown as JsonObject },
  roots: KINDS.map((kind) => `${OPENCODE}#/$defs/${kind}`),
});

// One retained value and where it sits: its kind, the document keys to it, the grammar's keys to its owner, the
// keys to its owner, and whether the record follows an ATIF field whole (a data part's record is a copy of its
// data).
interface Retained {
  readonly kind: RecordKind;
  readonly label: string;
  readonly keys: readonly FieldKey[];
  readonly root: readonly FieldKey[];
  readonly owner: readonly FieldKey[];
  readonly value: JsonValue;
  readonly followsData: boolean;
}

function payloadOf(
  owner: { extensions?: Record<string, unknown> } | undefined,
): Record<string, JsonValue> {
  const payload = owner?.extensions?.[VERBATIM_EXTENSION_NAMESPACE];

  return isJsonObject(payload) ? payload : {};
}

function stepKindOf(step: Step): RecordKind {
  if (step.source === "user") return "user";

  return step.source === "agent" ? "assistant" : "compaction";
}

// Every retained value of a document: the header's record (its harness beside it, held by the walk and not by
// the schema, is a payload key, not a record), each step's record, each part's and each call's.
function retainedOf(document: AtifTrajectory): Retained[] {
  const found: Retained[] = [];
  const note = (
    kind: RecordKind,
    label: string,
    owner: readonly FieldKey[],
    root: readonly FieldKey[],
    holder: { extensions?: Record<string, unknown> } | undefined,
    followsData = false,
  ): void => {
    const value = payloadOf(holder).record;
    if (value !== undefined) {
      found.push({
        kind,
        label: `${label}.record`,
        keys: [...owner, "extensions", VERBATIM_EXTENSION_NAMESPACE, "record"],
        root,
        owner,
        value,
        followsData,
      });
    }
  };
  for (const [index, entry] of document.trajectories.entries()) {
    const root = trajectoryKeys(document, index);
    const at: FieldKey[] = ["trajectories", index];
    note("session", `trajectories[${index}]`, [...at, "trajectory"], root, entry.trajectory);
    for (const [position, step] of entry.steps.entries()) {
      const stepAt = [...at, "steps", position];
      const stepRoot = [...root, "steps", position];
      const stepLabel = fieldPath(...stepRoot);
      note(stepKindOf(step), stepLabel, stepAt, stepRoot, step);
      for (const [part, content] of (step.content ?? []).entries()) {
        const kind = content.type === "data" ? "reasoning" : "text";
        note(
          kind,
          `${stepLabel}.content[${part}]`,
          [...stepAt, "content", part],
          [...stepRoot, "content", part],
          content,
          content.type === "data",
        );
      }
      for (const [call, action] of (step.actions ?? []).entries()) {
        note(
          "tool",
          `${stepLabel}.actions[${call}]`,
          [...stepAt, "actions", call],
          [...stepRoot, "actions", call],
          action,
        );
      }
    }
  }

  return found;
}

// The document as the store gives it back, its records the reader's.
async function stored(document: SessionDocument): Promise<SessionDocument> {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-record-census-"));
  try {
    const files = await write(document, PROFILE, { home, workspace: WORKSPACE });

    return await read(locate(home, files.sessionId));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

type Row = Readonly<Record<string, unknown>>;

function dataOf(row: Row): JsonObject {
  return row.data as JsonObject;
}

// The fixture's rows with every row shape 2.6.7 writes that the fixture and the foreign document lack, hand
// authored: a reasoning row with its time and native data; a prompt with metadata, mentioned agents and skills,
// and a file from a uri with a description and a mention; an idle row with metadata and an error; a response with
// metadata, a snapshot, native data, and a retry carrying the provider's response; a call with native data and a
// result item with native data; a running call with its metadata and durable data; a streaming call; a running
// compaction, and a completed one with native data; a text row with native data; and a response holding its
// parts inline, a text, a reasoning, and a tool item each with native data.
function coverageRows(): RowsFixture {
  const rows = withReasoningRow();
  const messages = (rows.session_message ?? []).flatMap((row): Row[] => {
    const data = dataOf(row);
    if (row.id === U1) {
      return [
        {
          ...row,
          data: {
            ...data,
            metadata: { source: "cli" },
            agents: [{ name: "explore", mention: MENTION }],
            skills: [{ id: "skill_notes", name: "notes", text: "Take notes.", mention: MENTION }],
            files: [
              {
                mime: "image/png",
                source: { type: "uri", uri: "file:///home/example/dot.png" },
                name: "dot.png",
                description: "a dot",
                mention: { start: 9, end: 13, text: "@dot" },
                data: PIXEL,
              },
            ],
          },
        },
      ];
    }
    if (row.id === A3) {
      return [
        {
          ...row,
          data: {
            ...data,
            metadata: { m: 1 },
            snapshot: { start: "snap_a", end: "snap_b", files: ["notes.txt"] },
            native: { k: 1 },
            retry: { attempt: 1, at: 1736935206000, error: OVERLOADED },
          },
        },
      ];
    }
    if (row.id === I1) {
      return [
        {
          ...row,
          data: {
            ...data,
            metadata: { reason: "done" },
            error: { type: "aborted", message: "stopped" },
          },
        },
      ];
    }
    if (row.id === C1) {
      return [
        { ...row, data: { ...data, native: { messages: [] } } },
        {
          id: C2,
          session_id: ROOT,
          type: "compaction",
          seq: 44,
          time_created: 1736935228200,
          time_updated: 1736935228200,
          data: {
            metadata: { keepID: "msg_example0000000000000000u3" },
            time: { created: 1736935228200 },
            status: "running",
            reason: "manual",
            summary: "## Objective",
          },
        },
      ];
    }
    if (row.id === CHILD2) {
      return [
        {
          ...row,
          data: {
            ...data,
            content: [
              { type: "text", text: "The notes mention a typo.", native: { n: 1 } },
              {
                type: "reasoning",
                text: "Checking.",
                native: { s: 1 },
                time: { created: 1736935212550 },
              },
              {
                type: "tool",
                id: "call_child_1",
                name: "read",
                native: { p: 1 },
                state: {
                  status: "completed",
                  input: { path: "/home/example/project/notes.txt" },
                  content: [{ type: "text", text: "the note" }],
                },
                time: { created: 1736935212650, ran: 1736935212700, completed: 1736935212800 },
              },
            ],
          },
        },
      ];
    }

    return [row];
  });
  const parts = (rows.session_part ?? []).flatMap((row): Row[] => {
    const data = dataOf(row);
    if (row.message_id === CHILD2) return [];
    if (row.call_id === "call_read_1") {
      const state = data.state as JsonObject;
      const content = state.content as JsonObject[];

      return [
        {
          ...row,
          data: {
            ...data,
            native: { provider: "x" },
            state: { ...state, content: [{ ...content[0], native: { raw: 1 } }] },
          },
        },
      ];
    }
    if (row.message_id === A3 && row.ordinal === 0) {
      return [{ ...row, data: { ...data, native: { t: 1 } } }];
    }
    if (row.message_id === A4) {
      return [
        row,
        {
          message_id: A4,
          session_id: ROOT,
          ordinal: 1,
          type: "tool",
          call_id: "call_run_1",
          time_created: 1736935221500,
          time_updated: 1736935221500,
          data: {
            type: "tool",
            id: "call_run_1",
            name: "bash",
            state: {
              status: "running",
              input: { command: "sleep 1" },
              metadata: { pid: 1 },
              data: { job: "j1" },
            },
            time: { created: 1736935221500, ran: 1736935221600 },
          },
        },
        {
          message_id: A4,
          session_id: ROOT,
          ordinal: 2,
          type: "tool",
          call_id: "call_stream_1",
          time_created: 1736935221700,
          time_updated: 1736935221700,
          data: {
            type: "tool",
            id: "call_stream_1",
            name: "read",
            state: { status: "streaming", input: '{"pa' },
            time: { created: 1736935221700 },
          },
        },
      ];
    }

    return [row];
  });

  return { ...rows, session_message: messages, session_part: parts };
}

// The coverage document: the coverage rows read through the plug-in, then a result file item (which the reader
// refuses on read, so no store gives it back) planted under the failed call's record.
async function coverageDocument(): Promise<SessionDocument> {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-record-coverage-"));
  try {
    buildStore(home, fixture<SchemaFixture>("schema.json"), coverageRows());
    const document = await read(locate(home));
    const steps = document.trajectory.trajectories[0]?.steps ?? [];
    const failed = steps.findIndex((step) =>
      (step.actions ?? []).some((action) => action.action_id === "call_read_2"),
    );
    const call =
      steps[failed]?.actions?.findIndex((action) => action.action_id === "call_read_2") ?? -1;
    const keys: FieldKey[] = [
      "trajectories",
      0,
      "steps",
      failed,
      "actions",
      call,
      "extensions",
      VERBATIM_EXTENSION_NAMESPACE,
      "record",
      "state",
    ];
    const trajectory = replacedAt(document.trajectory as unknown as JsonValue, keys, (state) => ({
      ...state,
      content: [
        { type: "file", mime: "image/png", uri: "file:///home/example/dot.png", name: "dot.png" },
      ],
    })) as unknown as AtifTrajectory;

    return { trajectory, blobs: document.blobs };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

// The mutations that are values at an object: every one under a free object (its whole subtree is the store's
// own data), the free key's own list at the object itself, none elsewhere.
function valuesAt(under: readonly FieldKey[]): readonly string[] {
  if (under.slice(0, -1).some((key) => typeof key === "string" && key in FREE)) {
    return RECORD_MUTATIONS.map(([name]) => name);
  }

  return FREE[String(under.at(-1))] ?? [];
}

// The record of the part at `index` of the step at `stepKeys` on the read-back, less its identity: the part's
// own, or the action's a marker names.
function partRecordAt(
  trajectory: AtifTrajectory,
  stepKeys: readonly FieldKey[],
  index: number,
): JsonObject | undefined {
  const step = getInUnsafe(trajectory, stepKeys) as Step | undefined;
  const part = step?.content?.[index];
  const holder =
    part?.type === "action"
      ? step?.actions?.find((action) => action.action_id === part.action_id)
      : part;
  const record = payloadOf(holder).record;
  if (!isJsonObject(record)) return undefined;

  const {
    ordinal: _ordinal,
    time_created: _created,
    time_updated: _updated,
    inline: _inline,
    ...fields
  } = record;

  return fields;
}

// What the read-back must hold for a mutation that is a value or the store's own, or the line where it does not.
function readBackVerdict(
  label: string,
  document: SessionDocument,
  trajectory: AtifTrajectory,
  back: SessionDocument,
  retained: Retained,
  under: readonly FieldKey[],
): string | undefined {
  if (retained.kind === "assistant" && under[0] === INLINE_LIST) {
    // The list empties, and the part at the item's index comes back from its own record, the item as read.
    const index = under[1] as number;
    const emptied = getInUnsafe(back.trajectory, [...retained.keys, INLINE_LIST]);
    const part = partRecordAt(back.trajectory, retained.owner, index);
    const item = getInUnsafe(document.trajectory, [...retained.keys, INLINE_LIST, index]);

    return isDeepStrictEqual(emptied, []) && isDeepStrictEqual(part, item)
      ? undefined
      : `${label}: the list read back ${JSON.stringify(emptied)} and the part ${JSON.stringify(part)}`;
  }
  const own = retained.followsData || under.includes(OWN_ON_READ_BACK);
  const at = own ? [...retained.keys, ...under] : retained.keys;
  // A part's identity is the writer's to mint (a part read inline takes a row once its record changed), so a
  // whole part record is compared less it.
  const lessIdentity = (value: unknown): unknown =>
    !own && retained.kind !== "session" && isJsonObject(value)
      ? Object.fromEntries(Object.entries(value).filter(([key]) => !PART_IDENTITY.includes(key)))
      : value;
  const expected = lessIdentity(
    own ? getInUnsafe(document.trajectory, at) : getInUnsafe(trajectory, at),
  );
  const actual = lessIdentity(getInUnsafe(back.trajectory, at));

  return isDeepStrictEqual(actual, expected)
    ? undefined
    : `${label}: read back ${JSON.stringify(actual)}, not ${JSON.stringify(expected)}`;
}

// One (object, mutation) pair's verdict: nothing, or the line naming what the walk left silent, named wrongly, or
// the store gave back changed. A mutation that is a value is written and read back: the record comes back with the
// planted value. Where the ATIF field is the truth, the mutation is named, or written and read back as the store's
// own.
async function verdict(
  document: SessionDocument,
  retained: Retained,
  under: readonly FieldKey[],
  [name, mutate]: (typeof RECORD_MUTATIONS)[number],
): Promise<string | undefined> {
  const label = `${retained.label}${under.length === 0 ? "" : `.${fieldPath(...under)}`}: ${name}`;
  const trajectory = replacedAt(
    document.trajectory as unknown as JsonValue,
    [...retained.keys, ...under],
    mutate,
  ) as unknown as AtifTrajectory;
  const { paths } = expectOnePass(
    (reduced) => unsupportedFields(reduced, document.blobs),
    trajectory,
    label,
  );
  const payload = retained.keys.slice(retained.keys.indexOf("extensions"));
  const keys = [...retained.root, ...payload, ...under];
  const named = covered(paths, keys, name === EXTRA ? "extra" : undefined);
  const own =
    retained.followsData ||
    under.includes(OWN_ON_READ_BACK) ||
    (retained.kind === "assistant" && under[0] === INLINE_LIST && under.length > 1);
  const value = valuesAt(under).includes(name) && !own;
  if (!value && !own) return named ? undefined : `${label}: silent, named ${JSON.stringify(paths)}`;
  if (value && paths.length > 0) return `${label}: a value, yet named ${JSON.stringify(paths)}`;
  if (own && named) return undefined;

  const back = await stored({ trajectory, blobs: document.blobs });

  return readBackVerdict(label, document, trajectory, back, retained, under);
}

// The census over one document: every (object, mutation) pair, with the objects counted and the lines the walk or
// the store got wrong.
async function census(
  document: SessionDocument,
): Promise<{ objects: number; cases: number; wrong: string[] }> {
  const wrong: string[] = [];
  let objects = 0;
  let cases = 0;
  for (const retained of retainedOf(document.trajectory)) {
    for (const under of objectPaths(retained.value)) {
      objects += 1;
      for (const mutation of RECORD_MUTATIONS) {
        cases += 1;
        const line = await verdict(document, retained, under, mutation);
        if (line !== undefined) wrong.push(line);
      }
    }
  }

  return { objects, cases, wrong };
}

/** The three documents the census runs over, each with its objects as measured, the floor of its census. */
const SOURCES: readonly (readonly [string, () => Promise<SessionDocument>, number])[] = [
  ["the fixture's", () => fixtureDocument(), 90],
  ["the foreign document's", () => stored(foreignDocument()), 53],
  ["the coverage document's", () => coverageDocument(), 147],
];

test.each(SOURCES)(
  "every object of %s retained records, mutated, is named on the first pass or read back as the law says",
  async (_label, documentOf, measured) => {
    const { objects, cases, wrong } = await census(await documentOf());
    expect(wrong).toEqual([]);
    expect(objects).toBeGreaterThanOrEqual(measured);
    expect(cases).toBe(objects * RECORD_MUTATIONS.length);
  },
  180_000,
);

// The three documents reach every object node the schema declares under its roots (tests/harnesses/schema-objects.ts):
// a declared node no census document holds is one the mutations never met. The fixture and the foreign document
// alone leave sixteen uncovered; the coverage document is hand authored to close them.
test("the census documents reach every object the record schema declares", async () => {
  const records: (readonly [string, JsonValue])[] = [];
  for (const [, documentOf] of SOURCES) {
    for (const { kind, value } of retainedOf((await documentOf()).trajectory)) {
      records.push([`${OPENCODE}#/$defs/${kind}`, value]);
    }
  }
  expect(OBJECTS.declared.size).toBeGreaterThan(30);
  expect(uncoveredObjects(OBJECTS, records)).toEqual([]);
}, 60_000);
