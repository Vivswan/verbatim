// Builds an OpenCode store under a scratch home from the hand-authored fixture rows, so every test reads and
// writes a database the fixture describes and never one a run recorded. The store is built without durability,
// synchronous off and every row in one transaction: a test home is thrown away, and a store that fsynced each
// row made a test slow enough to pass bun's per-test timeout beside other suites.
import { expect } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { hash } from "@opencode/core/instructions/index";
import { omit } from "es-toolkit";
import {
  type Action,
  type Step,
  verbatimExtension,
} from "../../../../src/atif/document/records.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { harness } from "../../../../src/harnesses/opencode/harness/harness.ts";
import { pick } from "../../../../src/harnesses/opencode/session/locate.ts";
import { readSession } from "../../../../src/harnesses/opencode/session/read.ts";
import { databasePath } from "../../../../src/harnesses/opencode/session/util.ts";
import { write } from "../../../../src/harnesses/opencode/session/write.ts";
import { probeDigest } from "../../../../src/profile/store/digest.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { fixtureProfile } from "../../../helpers/profile/fixtures.ts";
import { WORKSPACE } from "./foreign.ts";

const FIXTURES = resolve(import.meta.dir, "../../../fixtures/sessions/opencode");

/** The tables the writer touches, each with the order its rows compare in. */
export const TABLES: readonly [string, string][] = [
  ["project", "worktree"],
  ["session_v2", "time_created, id"],
  ["session_message", "session_id, seq"],
  ["session_part", "message_id, ordinal"],
  ["event_sequence", "aggregate_id"],
];

/** The profile the fixture store was built with, under the current digests so it reads as current. */
export const PROFILE: Profile = fixtureProfile(harness);

/** The same fixture's bodies in the Responses shape, as 2.7.0 sends them under the openai entry (one fenced build per route). */
export const RESPONSES_PROFILE = fixture<Profile>("profile-responses.json");

/** The same fixture's bodies in the Chat Completions shape, as 2.7.0 sends them under the github-copilot entry's chat route. */
export const CHAT_PROFILE = fixture<Profile>("profile-chat.json");

// The fixture's message ids the tests edit by.
export const U2 = "msg_example0000000000000000u2";
export const A1 = "msg_example0000000000000000a1";

/** A GIF89a header, base64, with no image data behind it: an attachment's bytes unlike the fixture's PNG. */
export const SECOND_PIXEL = "R0lGODlhAQABAAAAACw=";

// The fixture's attachment as 2.7.0's media reference: its bytes, their hash, and the mention naming it.
const MEDIA_BYTES = new Uint8Array(Buffer.from(SECOND_PIXEL, "base64"));
export const MEDIA_HASH = createHash("sha256").update(MEDIA_BYTES).digest("hex");
export const MENTION = { start: 0, end: 8, text: "@dot.png" };

/** The model the fixture session's rows name. */
export const SESSION_MODEL = "example-model";

/** A project configuration file that is not JSONC, which the harness drops with a warning (config.ts parseInfo). */
export const MALFORMED_PROJECT_CONFIGURATION = '{ "model": "openai/example-model" BAD';

/** The malformed file's syntax errors at their offsets, as the plug-in names them. */
export const MALFORMED_PROJECT_ERRORS =
  "InvalidSymbol at offset 34, CloseBraceExpected at offset 37";

/** The fixture schema: the tables the plug-in touches and the migration ids a bootstrapped store records. */
export interface SchemaFixture {
  readonly statements: readonly string[];
  readonly migrations: readonly string[];
}

/** The fixture rows, one list per table, in insertion order. */
export type RowsFixture = Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>;

/** Read a JSON fixture of this harness by file name. */
export function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(FIXTURES, name), "utf8")) as T;
}

/**
 * Create the store under `home` from a schema and rows, in the harness's WAL mode with the fsync per write off.
 *
 * @returns the database path
 */
export function buildStore(home: string, schema: SchemaFixture, rows: RowsFixture): string {
  const database = databasePath(home);
  mkdirSync(dirname(database), { recursive: true });
  const db = new DatabaseSync(database);
  try {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = OFF");
    db.exec("BEGIN");
    for (const statement of schema.statements) db.exec(statement);
    for (const id of schema.migrations) {
      db.prepare("INSERT INTO migration (id, time_completed) VALUES (?, ?)").run(id, 1736935200000);
    }

    for (const [table, list] of Object.entries(rows)) {
      for (const row of list) {
        const columns = Object.keys(row);
        const values = columns.map((column) => {
          const value = row[column];

          return typeof value === "object" && value !== null
            ? JSON.stringify(value)
            : (value as string | number | null);
        });
        db.prepare(
          `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
        ).run(...values);
      }
    }

    db.exec("COMMIT");
  } finally {
    db.close();
  }

  return database;
}

/** The fixture profile of `stem` keyed under `model`, its probe digest restamped under the profile's own identity, so a cache planted with it serves with nothing built. */
export function profileUnder(model: string, stem = "profile"): Profile {
  const profile = fixtureProfile(harness, stem);

  return { ...profile, model, probe_digest: probeDigest(harness, model, profile.provider) };
}

/** The fixture store built at `dir` from the fixture schema and rows; the database path. */
export function fixtureStore(dir: string): string {
  return buildStore(
    dir,
    fixture<SchemaFixture>("schema.json"),
    fixture<RowsFixture>("session.json"),
  );
}

/** The line the plug-in says for the malformed file at `path` (placementNotices), which request and verify relay. */
export function droppedConfigurationLine(path: string): string {
  return `the project configuration ${path} is not JSONC (${MALFORMED_PROJECT_ERRORS}); the harness drops it with a warning and runs on without its keys, and so does the derive`;
}

/** Every row of a table as stored, in the order given. */
export function tableRows(
  database: string,
  table: string,
  order: string,
): Record<string, unknown>[] {
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    return (
      db.prepare(`SELECT * FROM ${table} ORDER BY ${order}`).all() as Record<string, unknown>[]
    ).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}

/**
 * A reasoning row on the fixture's third response (2.7.0 AssistantReasoning), which the fixture's rows lack: the
 * one row kind the reader gives back as a data part.
 */
const REASONING_ROW = {
  message_id: "msg_example0000000000000000a3",
  session_id: "ses_example000000000000000000root",
  ordinal: 1,
  type: "reasoning",
  call_id: null,
  time_created: 1736935206100,
  time_updated: 1736935206400,
  data: {
    type: "reasoning",
    text: "Weighing the fix.",
    native: { signature: "sig" },
    time: { created: 1736935206100, completed: 1736935206400 },
  },
} as const;

/** The fixture rows with the reasoning row added. */
export function withReasoningRow(
  rows: RowsFixture = fixture<RowsFixture>("session.json"),
): RowsFixture {
  return { ...rows, session_part: [...(rows.session_part ?? []), REASONING_ROW] };
}

/**
 * The document the store under `home` holds for `id`, the home's only top-level session when none is named.
 *
 * @throws {Error} the store is missing or not the verified shape, holds no or several top-level sessions when none
 *   is named, or does not hold the named one
 */
export async function readStore(home: string, id = pick(home)): Promise<SessionDocument> {
  const document = await readSession(home, id);
  if (document === undefined) throw new Error(`no session ${id} under ${home}`);

  return document;
}

/** The fixture store read through the plug-in: built under a scratch home that is removed before this returns. */
export async function fixtureDocument(
  rows: RowsFixture = fixture<RowsFixture>("session.json"),
): Promise<SessionDocument> {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-fixture-"));

  buildStore(home.path, fixture<SchemaFixture>("schema.json"), rows);

  return await readStore(home.path);
}

// A tool record as the reader keeps one from a part row, over the state given: the shape the walk's schema holds a
// retained record to.
export function toolRecord(action: Action, state: JsonObject): JsonObject {
  const created = Date.parse(action.start_time ?? "2026-02-01T08:00:01.200Z");

  return {
    ordinal: 1,
    time_created: created,
    time_updated: created,
    type: "tool",
    id: action.action_id,
    name: action.name,
    state,
    time: { created },
  };
}

// The fixture rows with each message row and part row passed through an edit, for a store shaped one way.
export function withRows(
  messages: (row: Record<string, unknown>) => Record<string, unknown>,
  parts: (row: Record<string, unknown>) => Record<string, unknown> = (row) => row,
  rows: RowsFixture = fixture<RowsFixture>("session.json"),
): RowsFixture {
  return {
    ...rows,
    session_message: (rows.session_message ?? []).map(messages),
    session_part: (rows.session_part ?? []).map(parts),
  };
}

export function dataOf(row: Record<string, unknown>): Record<string, unknown> {
  return row.data as Record<string, unknown>;
}

// The store's rows, read, edited by `edit`, and written again: the source and target database paths, for a row
// by row comparison.
export async function rewritten(
  rows: RowsFixture,
  root: string,
  edit: (document: SessionDocument) => SessionDocument = (document) => document,
): Promise<{ readonly source: string; readonly target: string }> {
  const source = buildStore(join(root, "source"), fixture<SchemaFixture>("schema.json"), rows);
  const document = await readStore(join(root, "source"));
  const files = await write(edit(document), PROFILE, placedAt(join(root, "target"), WORKSPACE));

  return { source, target: files.paths[0] ?? "" };
}

export function expectSameRows(source: string, target: string): void {
  for (const [table, order] of TABLES) {
    expect(tableRows(target, table, order), table).toEqual(tableRows(source, table, order));
  }
}

// The written data of a message row, part row (by call id or by message and ordinal), or the session's model.
export function writtenData(
  target: string,
  table: string,
  pick: (row: Record<string, unknown>) => boolean,
): Record<string, unknown> {
  const orders: Readonly<Record<string, string>> = {
    session_v2: "id",
    session_message: "seq",
    session_part: "message_id, ordinal",
  };
  const row = tableRows(target, table, orders[table] ?? "id").find(pick);
  if (row === undefined) throw new Error(`no ${table} row written`);

  return JSON.parse(String(table === "session_v2" ? row.model : row.data)) as Record<
    string,
    unknown
  >;
}

export function editStep(
  document: SessionDocument,
  pick: (step: Step) => boolean,
  edit: (step: Step) => Step,
): SessionDocument {
  const [entry, ...rest] = document.trajectory.trajectories;
  if (entry === undefined) throw new Error("the fixture has no trajectory");

  return {
    ...document,
    trajectory: {
      ...document.trajectory,
      trajectories: [
        { ...entry, steps: entry.steps.map((step) => (pick(step) ? edit(step) : step)) },
        ...rest,
      ],
    },
  };
}

export function stepWithId(id: string): (step: Step) => boolean {
  return (step) => verbatimExtension("step", step)?.record.id === id;
}

export function seedMessage(
  id: string,
  patch: (data: Record<string, unknown>) => Record<string, unknown>,
) {
  return (rows: RowsFixture): RowsFixture =>
    withRows(
      (row) => (row.id === id ? { ...row, data: patch(dataOf(row)) } : row),
      (row) => row,
      rows,
    );
}

export const messageRow = (id: string) => (row: Record<string, unknown>) => row.id === id;

export const callRow = (id: string) => (row: Record<string, unknown>) => row.call_id === id;

// The fixture rows with U2's attachment as a media reference to MEDIA_HASH, its entry passed through `patch`.
export function mediaRows(
  patch: (file: Record<string, unknown>) => Record<string, unknown> = (file) => file,
): RowsFixture {
  return withRows((row) => {
    if (row.id !== U2) return row;

    const data = dataOf(row);
    const [first] = data.files as Record<string, unknown>[];
    const rest = first === undefined ? {} : omit(first, ["data"]);

    return { ...row, data: { ...data, files: [patch({ ...rest, uri: `media:${MEDIA_HASH}` })] } };
  });
}

// The blob file the media reference names, beside the database.
export function withBlob(database: string): void {
  mkdirSync(join(dirname(database), "blobs"), { recursive: true });
  writeFileSync(join(dirname(database), "blobs", MEDIA_HASH), MEDIA_BYTES);
}

/** A turn row as the reader keeps it: the row's identity and data, its kind on it. */
export function turnRow(row: Record<string, unknown>): JsonObject {
  const { data, ...identity } = omit(row, ["session_id"]);

  return { ...identity, ...(data as JsonObject) } as JsonObject;
}

/** The model-switched row 2.7.0 stores on a resume under another model, hand authored to its measured shape: the time, the model moved to, the one before. */
export function switchedRow(sessionId: string, seq: number): Record<string, unknown> {
  return {
    id: "msg_example0000000000000000m1",
    session_id: sessionId,
    type: "model-switched",
    seq,
    time_created: 1736935207200,
    time_updated: 1736935207200,
    data: {
      time: { created: 1736935207200 },
      model: { id: "probe-model", providerID: "anthropic" },
      previous: { id: "probe-model", providerID: "verbatim", variant: "default" },
    },
  };
}

/** The agent-switched row 2.7.0 stores on a resume under another agent off an empty agent column, hand authored to its measured shape: the time and the agent moved to; the fixture holds the shape naming the previous agent. */
export function agentSwitchedRow(sessionId: string, seq: number): Record<string, unknown> {
  const created = 1736935200000 + seq * 1000;

  return {
    id: `msg_example00000000000000g${String(seq).padStart(3, "0")}`,
    session_id: sessionId,
    type: "agent-switched",
    seq,
    time_created: created,
    time_updated: created,
    data: { time: { created }, agent: "plan" },
  };
}

/** The date source's value at the fixture epoch's start and the one a later day reads, in the `Date.toDateString()` form the harness hashes with its own `hash` (instructions/builtins.ts, instructions/index.ts). */
export const EPOCH_DATE = "Wed Jan 15 2025";
export const NEXT_DATE = "Thu Jan 16 2025";

/**
 * The `system` row 2.7.0 stores before a turn whose day differs from the epoch's, hand authored to the projector's
 * shape (session/projector.ts, instructions.updated): the date source's `changed` text, the description naming the
 * source, and the notice metadata with the source's new hash.
 */
export function noticeRow(sessionId: string, seq: number): Record<string, unknown> {
  const created = 1736935200000 + seq * 1000;

  return {
    id: `msg_example00000000000000n${String(seq).padStart(3, "0")}`,
    session_id: sessionId,
    type: "system",
    seq,
    time_created: created,
    time_updated: created,
    data: {
      time: { created },
      text: `Today's date is now: ${NEXT_DATE}`,
      description: "Instructions updated: core/date",
      metadata: {
        notice: "instructions",
        instructionSources: ["core/date"],
        instructionDelta: { "core/date": hash(NEXT_DATE) },
      },
    },
  };
}

/**
 * The instruction epoch rows of a session whose date source read `date` (EPOCH_DATE) at `epochStart`
 * (instruction-state.ts): the state row with the date source alone, current through the same sequence, its values
 * as JSON, and the blob row its hash names, as JSON.
 */
export function instructionEpochRows(
  sessionId: string,
  epochStart = 1,
  date = EPOCH_DATE,
): RowsFixture {
  const hashed = hash(date);

  return {
    instruction_state: [
      {
        session_id: sessionId,
        epoch_start: epochStart,
        through_seq: epochStart,
        initial_values: { "core/date": hashed },
        current_values: { "core/date": hashed },
      },
    ],
    instruction_blob: [{ hash: hashed, value: JSON.stringify(date) }],
  };
}
