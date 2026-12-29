// The two round trips the writer owes: a store read and written back is the same rows (the project id aside,
// which the harness derives by a scheme of its own), and a document written and read back is the same document
// plus verbatim's namespace. A column the writer invents or drops, or a data key it reorders, shows up here as
// a row diff before a resume of the written session would fail.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sha256Urn } from "../../../../src/atif/document/blobs.ts";
import { UnwritableDocumentError } from "../../../../src/atif/document/model.ts";
import {
  type Action,
  type AtifTrajectory,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
  verbatimExtension,
} from "../../../../src/atif/document/records.ts";
import { parseAtifV2 } from "../../../../src/atif/v2/read.ts";
import { writeAtifV2 } from "../../../../src/atif/v2/write.ts";
import {
  type SessionDocument,
  UnsupportedFieldsError,
  withoutFields,
} from "../../../../src/harnesses/contract/records.ts";
import { HARNESS_NAME, SESSION_TITLE } from "../../../../src/harnesses/opencode/harness/records.ts";
import { locate } from "../../../../src/harnesses/opencode/session/locate.ts";
import { read } from "../../../../src/harnesses/opencode/session/read.ts";
import { databasePath } from "../../../../src/harnesses/opencode/session/util.ts";
import { write } from "../../../../src/harnesses/opencode/session/write.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import { isJsonObject, type JsonObject } from "../../../../src/shared/json.ts";
import { ACTION_REFUSALS, PARENTED_ROOT } from "../harness/refusals.ts";
import {
  buildStore,
  fixture,
  type RowsFixture,
  type SchemaFixture,
  stripNamespace,
  tableRows,
} from "../harness/store.ts";

const WORKSPACE = "/home/example/project";
const TABLES: readonly [string, string][] = [
  ["project", "worktree"],
  ["session_v2", "time_created, id"],
  ["session_message", "session_id, seq"],
  ["session_part", "message_id, ordinal"],
  ["event_sequence", "aggregate_id"],
];
const PROFILE = fixture<Profile>("profile.json");
const U2 = "msg_example0000000000000000u2";
const A1 = "msg_example0000000000000000a1";
const A2 = "msg_example0000000000000000a2";
const C1 = "msg_example0000000000000000c1";
const SECOND_PIXEL = "R0lGODlhAQABAAAAACw=";
const PIXEL_BYTES =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC";
const NAMESPACE = JSON.stringify(VERBATIM_EXTENSION_NAMESPACE);

// The error a write throws, or nothing.
async function refusalOf(document: SessionDocument, home: string): Promise<unknown> {
  return write(document, PROFILE, { home, workspace: WORKSPACE }).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
}

// The paths of a typed refusal, which `error` must be.
function refusedPaths(error: unknown): string[] {
  expect(error).toBeInstanceOf(UnsupportedFieldsError);

  return (error as UnsupportedFieldsError).paths;
}

// A document a user could hand to `to` with no extension of ours on it.
const FRESH_TRAJECTORY: AtifTrajectory = {
  meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" },
  sessions: [
    {
      type: "session",
      session_id: "ses_fresh00000000000000000000001",
      session: { start_time: "2026-02-01T08:00:00.000Z" },
    },
  ],
  trajectories: [
    {
      type: "trajectory",
      session_id: "ses_fresh00000000000000000000001",
      trajectory_id: "ses_fresh00000000000000000000001",
      trajectory: {
        start_time: "2026-02-01T08:00:00.000Z",
        agent: {
          name: "opencode",
          version: "2.6.7",
          model: { name: "example-model", provider: "anthropic" },
        },
        environments: [{ cwd: WORKSPACE }],
      },
      steps: [
        {
          source: "user",
          start_time: "2026-02-01T08:00:00.000Z",
          content: [{ type: "text", text: "Say hi." }],
        },
        {
          source: "agent",
          agent_name: "build",
          start_time: "2026-02-01T08:00:01.000Z",
          model: { name: "example-model", provider: "anthropic" },
          content: [
            { type: "text", text: "Checking." },
            { type: "action", action_id: "call_shell_1" },
          ],
          actions: [
            {
              action_id: "call_shell_1",
              name: "shell",
              arguments: { command: "printf hi" },
              output: [{ type: "text", text: "hi" }],
              start_time: "2026-02-01T08:00:01.200Z",
              end_time: "2026-02-01T08:00:01.400Z",
            },
          ],
          metrics: {
            input_tokens: 500,
            output_tokens: 8,
          },
          end_time: "2026-02-01T08:00:02.000Z",
          stop_reason: "tool-calls",
        },
        {
          source: "agent",
          agent_name: "build",
          start_time: "2026-02-01T08:00:03.000Z",
          model: { name: "example-model", provider: "anthropic" },
          content: [{ type: "text", text: "hi" }],
          metrics: {
            input_tokens: 520,
            output_tokens: 2,
          },
          end_time: "2026-02-01T08:00:04.000Z",
          stop_reason: "stop",
        },
      ],
    },
  ],
  extensions: [],
};

const FRESH: SessionDocument = { trajectory: FRESH_TRAJECTORY, blobs: new Map() };

// A tool record as the reader keeps one from a part row, over the state given: the shape the walk's schema holds a
// retained record to.
function toolRecord(action: Action, state: JsonObject): JsonObject {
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
function withRows(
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

function dataOf(row: Record<string, unknown>): Record<string, unknown> {
  return row.data as Record<string, unknown>;
}

test("to(from(s)) writes the fixture rows back byte for byte", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-"));
  const source = join(root, "source");
  const target = join(root, "target");
  try {
    const sourceDb = buildStore(
      source,
      fixture<SchemaFixture>("schema.json"),
      fixture<RowsFixture>("session.json"),
    );
    const document = await read(locate(source));
    const files = await write(document, PROFILE, { home: target, workspace: WORKSPACE });
    expect(files.sessionId).toBe("ses_example000000000000000000root");
    for (const [table, order] of TABLES) {
      expect(tableRows(files.paths[0] ?? "", table, order)).toEqual(
        tableRows(sourceDb, table, order),
      );
    }

    expect(tableRows(files.paths[0] ?? "", "migration", "rowid").map((row) => row.id)).toEqual([
      ...fixture<SchemaFixture>("schema.json").migrations,
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The recorded project id is kept only while the destination holds no project row under it for another
// directory: a store where that id names a clone's worktree gets a project row for the workspace under a minted id.
// A destination holding the id the writer would mint for the workspace under another directory is the destination's
// state: a plain error naming the id and that directory, never the store's own constraint message.
test("a destination holding the workspace's minted project id under another worktree is refused by a plain error naming both", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-minted-clone-"));
  const source = join(root, "source");
  const target = join(root, "target");
  try {
    const minted = createHash("sha1").update(WORKSPACE).digest("hex");
    const rows = fixture<RowsFixture>("session.json");
    buildStore(source, fixture<SchemaFixture>("schema.json"), {
      ...rows,
      project: (rows.project ?? []).map((row) => ({ ...row, id: minted })),
      session_v2: (rows.session_v2 ?? []).map((row) => ({ ...row, project_id: minted })),
    });
    const document = await read(locate(source));
    const [project] = rows.project ?? [];
    if (project === undefined) throw new Error("the fixture has no project row");

    buildStore(target, fixture<SchemaFixture>("schema.json"), {
      project: [{ ...project, id: minted, worktree: "/home/example/clone" }],
    });
    const thrown = await write(document, PROFILE, { home: target, workspace: WORKSPACE }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(UnwritableDocumentError);
    expect((thrown as Error).message).toBe(
      `${HARNESS_NAME} refuses the project for ${WORKSPACE}: project id ${minted} is already in the store under worktree /home/example/clone`,
    );
    expect(tableRows(databasePath(target), "session_v2", "id")).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a destination holding the recorded project id under another worktree gets the workspace's project under a minted id", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-clone-"));
  const source = join(root, "source");
  const target = join(root, "target");
  try {
    buildStore(source, fixture<SchemaFixture>("schema.json"), fixture<RowsFixture>("session.json"));
    const document = await read(locate(source));
    const [project] = fixture<RowsFixture>("session.json").project ?? [];
    if (project === undefined) throw new Error("the fixture has no project row");

    buildStore(target, fixture<SchemaFixture>("schema.json"), {
      project: [{ ...project, worktree: "/home/example/clone" }],
    });
    const files = await write(document, PROFILE, { home: target, workspace: WORKSPACE });
    const projects = tableRows(files.paths[0] ?? "", "project", "worktree");
    expect(projects.map((row) => [row.worktree, row.id])).toEqual([
      ["/home/example/clone", project.id],
      [WORKSPACE, createHash("sha1").update(WORKSPACE).digest("hex")],
    ]);
    const sessions = tableRows(files.paths[0] ?? "", "session_v2", "id");
    expect(new Set(sessions.map((row) => row.project_id))).toEqual(
      new Set([createHash("sha1").update(WORKSPACE).digest("hex")]),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a document written to an ATIF file and parsed back, the derived fields the file carries included, writes and reads back as itself", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-file-"));
  const source = join(scratch, "source");
  const home = join(scratch, "home");
  try {
    buildStore(source, fixture<SchemaFixture>("schema.json"), fixture<RowsFixture>("session.json"));
    const stored = await read(locate(source));
    const [root, ...others] = stored.trajectory.trajectories;
    if (root === undefined) throw new Error("the fixture has no trajectory");

    // The session row's start precedes its first message, as a live session's does; the file's rollups count
    // from it, and the writer must derive them the same way.
    const earlier = new Date(Date.parse(root.trajectory.start_time ?? "") - 1000).toISOString();
    const document = {
      ...stored.trajectory,
      sessions: stored.trajectory.sessions.map((record) => ({
        ...record,
        session: { ...record.session, start_time: earlier },
      })),
      trajectories: [
        { ...root, trajectory: { ...root.trajectory, start_time: earlier } },
        ...others,
      ],
    };
    const fromFile = parseAtifV2(writeAtifV2(document)).document;
    const [entry] = fromFile.trajectories;
    expect(entry?.trajectory.status).toBeDefined();
    expect(entry?.trajectory.ancestor_trajectory_ids).toBeDefined();
    expect(entry?.trajectory.final_metrics).toBeDefined();

    const files = await write({ trajectory: fromFile, blobs: stored.blobs }, PROFILE, {
      home,
      workspace: WORKSPACE,
    });
    const back = await read(locate(home, files.sessionId));
    expect(stripNamespace(back.trajectory)).toEqual(stripNamespace(document));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("a field the store has no home for is refused by its path before the store exists, a write that fails after the store was created leaves a fresh home empty, and an existing home's store stays intact", async () => {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-refused-"));
  try {
    const [entry] = FRESH_TRAJECTORY.trajectories;
    if (entry === undefined) throw new Error("the fresh document is short");

    // A stop reason the store lacks is refused by its path, every field at once, with nothing created.
    const refused: SessionDocument = {
      blobs: new Map(),
      trajectory: {
        ...FRESH_TRAJECTORY,
        trajectories: [
          {
            ...entry,
            trajectory: { ...entry.trajectory, tags: ["x"] },
            steps: entry.steps.map((step) =>
              step.source === "agent" ? { ...step, stop_reason: "cancelled" } : step,
            ),
          },
        ],
      },
    };
    const error = await refusalOf(refused, home);
    expect((error as UnsupportedFieldsError).fields).toEqual([
      { path: "tags", why: "the store has no field for it" },
      {
        path: "steps[1].stop_reason",
        why: "the store holds a finish of stop, length, tool-calls, content-filter, error, unknown; another word would read back changed",
      },
      {
        path: "steps[2].stop_reason",
        why: "the store holds a finish of stop, length, tool-calls, content-filter, error, unknown; another word would read back changed",
      },
    ]);
    expect(existsSync(databasePath(home))).toBe(false);
    expect(existsSync(join(home, ".local"))).toBe(false);

    // A row exemplar the profile lacks is met while the rows are built, after the store exists: the store goes,
    // the file, its sidecars, and the directories the write made.
    const partial: Profile = {
      ...PROFILE,
      exemplars: Object.fromEntries(
        Object.entries(PROFILE.exemplars).filter(([kind]) => kind !== "message.assistant"),
      ),
    };
    const noExemplar = "has no exemplar message.assistant";
    await expect(write(FRESH, partial, { home, workspace: WORKSPACE })).rejects.toThrow(noExemplar);
    expect(existsSync(databasePath(home))).toBe(false);
    expect(existsSync(join(home, ".local"))).toBe(false);

    // A home named with a trailing slash keeps the home itself.
    await expect(write(FRESH, partial, { home: `${home}/`, workspace: WORKSPACE })).rejects.toThrow(
      noExemplar,
    );
    expect(existsSync(home)).toBe(true);
    expect(existsSync(join(home, ".local"))).toBe(false);

    // A directory that stood before the write stays; only what the write made goes.
    mkdirSync(join(home, ".local", "share"), { recursive: true });
    await expect(write(FRESH, partial, { home, workspace: WORKSPACE })).rejects.toThrow(noExemplar);
    expect(existsSync(join(home, ".local", "share"))).toBe(true);
    expect(existsSync(join(home, ".local", "share", "opencode"))).toBe(false);

    // The same document again is refused once the store exists, by the session id it already holds.
    const files = await write(FRESH, PROFILE, { home, workspace: WORKSPACE });
    await expect(write(FRESH, PROFILE, { home, workspace: WORKSPACE })).rejects.toThrow(
      `${HARNESS_NAME} refuses trajectory_id: session ses_fresh00000000000000000000001 is already in`,
    );
    const back = await read(locate(home, files.sessionId));
    expect(back.trajectory.trajectories).toHaveLength(1);
    expect(tableRows(files.paths[0] ?? "", "session_v2", "id")).toHaveLength(1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("an agent step with no model name anywhere is the writer's own error before anything is created, and an empty provider is refused by its path, the plug-in's standing for it", async () => {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-model-"));
  try {
    const [entry] = FRESH_TRAJECTORY.trajectories;
    if (entry === undefined) throw new Error("the fresh document is short");

    const { model: _agentModel, ...agent } = entry.trajectory.agent;
    const nameless: SessionDocument = {
      blobs: new Map(),
      trajectory: {
        ...FRESH_TRAJECTORY,
        trajectories: [
          {
            ...entry,
            trajectory: { ...entry.trajectory, agent },
            steps: entry.steps.map(({ model: _model, ...step }) => step),
          },
        ],
      },
    };
    await expect(write(nameless, PROFILE, { home, workspace: WORKSPACE })).rejects.toThrow(
      "opencode cannot write steps[1].model: the store holds no model named undefined",
    );
    expect(existsSync(join(home, ".local"))).toBe(false);

    const emptyProvider: SessionDocument = {
      blobs: new Map(),
      trajectory: {
        ...FRESH_TRAJECTORY,
        trajectories: [
          {
            ...entry,
            trajectory: {
              ...entry.trajectory,
              agent: { ...agent, model: { name: "example-model", provider: "" } },
            },
          },
        ],
      },
    };
    expect(refusedPaths(await refusalOf(emptyProvider, home))).toEqual(["agent.model.provider"]);
    expect(existsSync(join(home, ".local"))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("from(to(x)) is x plus verbatim's namespace, and the session title the harness would otherwise ask a model for", async () => {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-fresh-"));
  try {
    const files = await write(FRESH, PROFILE, { home, workspace: WORKSPACE });
    const back = await read(locate(home, files.sessionId));
    const [session] = FRESH_TRAJECTORY.sessions;
    const [entry] = FRESH_TRAJECTORY.trajectories;
    if (session === undefined || entry === undefined)
      throw new Error("the fresh document is short");

    expect(stripNamespace(back.trajectory)).toEqual({
      ...FRESH_TRAJECTORY,
      sessions: [{ ...session, session: { ...session.session, title: SESSION_TITLE } }],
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
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a session already in the store is refused, and so is a document with two roots", async () => {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-refuse-"));
  try {
    await write(FRESH, PROFILE, { home, workspace: WORKSPACE });
    // A collision is the destination's state: a plain error with its own message, not the document's class.
    const collision = await write(FRESH, PROFILE, { home, workspace: WORKSPACE }).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(collision).toBeInstanceOf(Error);
    expect(collision).not.toBeInstanceOf(UnwritableDocumentError);
    expect((collision as Error).message).toContain(
      `${HARNESS_NAME} refuses trajectory_id: session ses_fresh00000000000000000000001 is already in`,
    );
    // A document with no trajectory is one no drop makes writable: the shared error, as the CLI's workspace default
    // raises it, so both paths say one thing.
    const rootless = await write(
      { ...FRESH, trajectory: { ...FRESH_TRAJECTORY, trajectories: [] } },
      PROFILE,
      { home: join(home, "rootless"), workspace: WORKSPACE },
    ).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(rootless).toBeInstanceOf(UnwritableDocumentError);
    expect((rootless as Error).message).toBe(
      "verbatim cannot write the document: the document holds no trajectory",
    );
    expect(existsSync(join(home, "rootless"))).toBe(false);
    const twoRoots: SessionDocument = {
      blobs: FRESH.blobs,
      trajectory: {
        ...FRESH_TRAJECTORY,
        trajectories: FRESH_TRAJECTORY.trajectories.flatMap((entry) => [
          entry,
          { ...entry, trajectory_id: "ses_other" },
        ]),
      },
    };
    expect(refusedPaths(await refusalOf(twoRoots, join(home, "two")))).toEqual(["trajectories[1]"]);
    expect(existsSync(join(home, "two"))).toBe(false);
    // A root naming a parent is refused at the field, as the other three harnesses refuse it, and a parentless
    // trajectory after it goes whole as unreachable, the first candidate staying the session; dropped, the root
    // is parentless and writes as the session.
    const parentedCases: readonly (readonly [string, AtifTrajectory, string[]])[] = [
      ["parented", PARENTED_ROOT.edit(FRESH_TRAJECTORY), [PARENTED_ROOT.path]],
      ["mixed", PARENTED_ROOT.edit(twoRoots.trajectory), [PARENTED_ROOT.path, "trajectories[1]"]],
    ];
    for (const [name, trajectory, paths] of parentedCases) {
      const refused = await refusalOf({ blobs: FRESH.blobs, trajectory }, join(home, name));
      expect(refusedPaths(refused).toSorted()).toEqual(paths);
      expect(
        (refused as UnsupportedFieldsError).fields.find(
          (field) => field.path === PARENTED_ROOT.path,
        )?.why,
      ).toBe(PARENTED_ROOT.why);
      expect(existsSync(join(home, name))).toBe(false);
      const less = await write(
        { blobs: FRESH.blobs, trajectory: withoutFields(trajectory, paths) },
        PROFILE,
        { home: join(home, `${name}-less`), workspace: WORKSPACE },
      );
      expect(less.sessionId).toBe("ses_fresh00000000000000000000001");
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("an edited step wins over the identity record it still carries: its times, its stop reason, and a cleared tool error follow the ATIF fields", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-edit-"));
  const source = join(root, "source");
  const target = join(root, "target");
  try {
    buildStore(source, fixture<SchemaFixture>("schema.json"), fixture<RowsFixture>("session.json"));
    const document = await read(locate(source));
    const [root] = document.trajectory.trajectories;
    if (root === undefined) throw new Error("the fixture has no trajectory");

    const steps = root.steps.map((step, index) => {
      if (index === 1)
        return {
          ...step,
          start_time: "2025-01-15T10:00:02.250Z",
          end_time: "2025-01-15T10:00:03.750Z",
          stop_reason: "stop",
        };
      if (index === 2) {
        const actions = (step.actions ?? []).map((action) => {
          const { errored: _errored, error: _error, ...kept } = action;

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
    const files = await write(edited, PROFILE, { home: target, workspace: WORKSPACE });
    const messages = tableRows(files.paths[0] ?? "", "session_message", "seq");
    expect(messages[1]?.time_created).toBe(1736935202250);
    const first = JSON.parse(String(messages[1]?.data)) as {
      time: Record<string, number>;
      finish: string;
      rawFinish: string;
    };
    expect([first.finish, first.rawFinish]).toEqual(["stop", "end_turn"]);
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
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const { name, edit, path, why, writer } of ACTION_REFUSALS) {
  test(`the writer refuses ${name} by its path`, async () => {
    const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-refusal-"));
    try {
      const steps = FRESH_TRAJECTORY.trajectories[0]?.steps ?? [];
      const edited = steps.map((step, index) => (index === 1 ? edit(step) : step));
      const document: SessionDocument = {
        blobs: FRESH.blobs,
        trajectory: {
          ...FRESH_TRAJECTORY,
          trajectories: FRESH_TRAJECTORY.trajectories.map((entry) => ({ ...entry, steps: edited })),
        },
      };
      const error = await refusalOf(document, home);
      if (writer === undefined) {
        expect((error as UnsupportedFieldsError).fields).toEqual([
          { path: `steps[1].${path}`, why },
        ]);
      } else {
        expect(refusedPaths(error).toSorted()).toEqual(
          writer.map((own) => `steps[1].${own}`).toSorted(),
        );
      }
      expect(existsSync(join(home, ".local"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
}

test("a failed call keeps the text it produced beside its error", async () => {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-failed-output-"));
  try {
    const steps = FRESH_TRAJECTORY.trajectories[0]?.steps ?? [];
    const edited = steps.map((step, index) =>
      index === 1
        ? {
            ...step,
            actions: (step.actions ?? []).map((action) => ({
              ...action,
              errored: true,
              error: { code: "tool.execution", message: "exit 1" },
            })),
          }
        : step,
    );
    const document: SessionDocument = {
      blobs: FRESH.blobs,
      trajectory: {
        ...FRESH_TRAJECTORY,
        trajectories: FRESH_TRAJECTORY.trajectories.map((entry) => ({ ...entry, steps: edited })),
      },
    };
    const files = await write(document, PROFILE, { home, workspace: WORKSPACE });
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
    const back = await read(locate(home, files.sessionId));
    const action = back.trajectory.trajectories[0]?.steps[1]?.actions?.[0];
    expect(action?.output).toEqual([{ type: "text", text: "hi" }]);
    expect(action?.error).toEqual({ code: "tool.execution", message: "exit 1" });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("edited action times set the part row's times, the embedded ones included", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-times-"));
  const source = join(root, "source");
  const target = join(root, "target");
  try {
    buildStore(source, fixture<SchemaFixture>("schema.json"), fixture<RowsFixture>("session.json"));
    const document = await read(locate(source));
    const [first] = document.trajectory.trajectories;
    if (first === undefined) throw new Error("the fixture has no trajectory");

    const steps = first.steps.map((step, index) =>
      index === 1
        ? {
            ...step,
            actions: (step.actions ?? []).map((action) => ({
              ...action,
              start_time: "2025-01-15T10:00:02.100Z",
              end_time: "2025-01-15T10:00:03.900Z",
            })),
          }
        : step,
    );
    const edited = {
      blobs: document.blobs,
      trajectory: { ...document.trajectory, trajectories: [{ ...first, steps }] },
    };
    const files = await write(edited, PROFILE, { home: target, workspace: WORKSPACE });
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
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const REFUSED: readonly { readonly name: string; readonly step: Step; readonly path: string }[] = [
  // A system step with no compaction has no row, so the step is refused whole.
  {
    name: "a system step without a compaction",
    step: {
      source: "system",
      start_time: "2026-02-01T08:00:05.000Z",
      content: [{ type: "text", text: "note" }],
    },
    path: "steps[3]",
  },
  {
    name: "an agent step carrying a compaction",
    step: {
      source: "agent",
      start_time: "2026-02-01T08:00:05.000Z",
      compaction: { trigger: "auto", summary: "## Objective\n- x" },
    },
    path: "steps[3].compaction",
  },
];

for (const { name, step, path } of REFUSED) {
  test(`${name} is refused by its path`, async () => {
    const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-refused-"));
    try {
      const document: SessionDocument = {
        blobs: FRESH.blobs,
        trajectory: {
          ...FRESH_TRAJECTORY,
          trajectories: FRESH_TRAJECTORY.trajectories.map((entry) => ({
            ...entry,
            steps: [...entry.steps, step],
          })),
        },
      };
      expect(refusedPaths(await refusalOf(document, home))).toEqual([path]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
}

test("a blob that does not hash to its digest is the document's defect, the writer's own error before anything is created", async () => {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-blob-"));
  try {
    const digest =
      "urn:sha256:0000000000000000000000000000000000000000000000000000000000000000" as const;
    const steps = FRESH_TRAJECTORY.trajectories[0]?.steps ?? [];
    const withImage = steps.map((step, index) =>
      index === 0
        ? {
            ...step,
            content: [
              ...(step.content ?? []),
              {
                type: "image" as const,
                source: { digest, media_type: "image/png", filename: "x.png" },
              },
            ],
          }
        : step,
    );
    const document: SessionDocument = {
      blobs: new Map([[digest, new Uint8Array([1, 2, 3])]]),
      trajectory: {
        ...FRESH_TRAJECTORY,
        trajectories: FRESH_TRAJECTORY.trajectories.map((entry) => ({
          ...entry,
          steps: withImage,
        })),
      },
    };
    await expect(write(document, PROFILE, { home, workspace: WORKSPACE })).rejects.toThrow(
      `${HARNESS_NAME} cannot write steps[0].content[1].source.digest: the blob under it does not hash to it`,
    );
    expect(existsSync(join(home, ".local"))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// 2.6.7 holds a call as streaming, running, completed, or error: a call with neither a result nor an error has
// no state unless the store read it in an unfinished one, which is written back as read; the step's one call
// takes its list with it, since the reader gives no empty list back.
test("a call with neither output nor error is refused with its marker, and one the store read as running is written back running", async () => {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-unanswered-"));
  try {
    const unanswered = (state?: JsonObject): SessionDocument => {
      const steps = FRESH_TRAJECTORY.trajectories[0]?.steps ?? [];
      const edited = steps.map((step, index) =>
        index === 1
          ? {
              ...step,
              actions: (step.actions ?? []).map(({ output: _output, end_time: _end, ...rest }) =>
                state === undefined
                  ? rest
                  : {
                      ...rest,
                      extensions: {
                        [VERBATIM_EXTENSION_NAMESPACE]: { record: toolRecord(rest, state) },
                      },
                    },
              ),
            }
          : step,
      );

      return {
        blobs: FRESH.blobs,
        trajectory: {
          ...FRESH_TRAJECTORY,
          trajectories: FRESH_TRAJECTORY.trajectories.map((entry) => ({ ...entry, steps: edited })),
        },
      };
    };
    expect(refusedPaths(await refusalOf(unanswered(), home)).toSorted()).toEqual([
      "steps[1].actions",
      "steps[1].content[1]",
    ]);
    expect(existsSync(join(home, ".local"))).toBe(false);

    const running = unanswered({
      status: "running",
      input: { command: "printf hi" },
      metadata: {},
    });
    const files = await write(running, PROFILE, { home, workspace: WORKSPACE });
    const row = tableRows(files.paths[0] ?? "", "session_part", "message_id, ordinal").find(
      (part) => part.call_id === "call_shell_1",
    );
    const data = JSON.parse(String(row?.data)) as { state: Record<string, unknown> };
    expect(data.state).toEqual({
      status: "running",
      input: { command: "printf hi" },
      metadata: {},
    });
    const back = await read(locate(home, files.sessionId));
    const action = back.trajectory.trajectories[0]?.steps[1]?.actions?.[0];
    expect(action?.output).toBeUndefined();
    expect(action?.error).toBeUndefined();
    expect(verbatimExtension("action", action ?? {})?.record.state).toMatchObject({
      status: "running",
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// 2.6.7 holds a streaming call's input as the text received so far: a call read in that state is written back
// with that text under the record, and ATIF's object arguments beside it have no row.
test("a call read while its input streamed is written back streaming with that text, and arguments beside it are refused by their path", async () => {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-streaming-"));
  try {
    const streaming = (keepArguments: boolean): SessionDocument => {
      const steps = FRESH_TRAJECTORY.trajectories[0]?.steps ?? [];
      const edited = steps.map((step, index) =>
        index === 1
          ? {
              ...step,
              actions: (step.actions ?? []).map(
                ({ output: _output, end_time: _end, arguments: given, ...rest }) => ({
                  ...rest,
                  ...(keepArguments ? { arguments: given } : {}),
                  extensions: {
                    [VERBATIM_EXTENSION_NAMESPACE]: {
                      record: toolRecord(rest, { status: "streaming", input: '{"comm' }),
                    },
                  },
                }),
              ),
            }
          : step,
      );

      return {
        blobs: FRESH.blobs,
        trajectory: {
          ...FRESH_TRAJECTORY,
          trajectories: FRESH_TRAJECTORY.trajectories.map((entry) => ({ ...entry, steps: edited })),
        },
      };
    };
    expect(refusedPaths(await refusalOf(streaming(true), home))).toEqual([
      "steps[1].actions[0].arguments",
    ]);
    expect(existsSync(join(home, ".local"))).toBe(false);

    const files = await write(streaming(false), PROFILE, { home, workspace: WORKSPACE });
    const row = tableRows(files.paths[0] ?? "", "session_part", "message_id, ordinal").find(
      (part) => part.call_id === "call_shell_1",
    );
    const data = JSON.parse(String(row?.data)) as { state: Record<string, unknown> };
    expect(data.state).toEqual({ status: "streaming", input: '{"comm' });
    const back = await read(locate(home, files.sessionId));
    const action = back.trajectory.trajectories[0]?.steps[1]?.actions?.[0];
    expect(action?.arguments).toBeUndefined();
    expect(verbatimExtension("action", action ?? {})?.record).toMatchObject({
      name: "shell",
      state: { status: "streaming", input: '{"comm' },
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// A row's tokens and cost are each optional (2.6.7): a row with neither writes back with neither, one with a cost
// and no tokens writes back so, since the record keeps each as read while the step's metrics are what they read as.
test("a row's usage comes back in the shape it had: none for none, a cost without tokens as such", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-usage-"));
  const source = join(root, "source");
  const target = join(root, "target");
  try {
    const rows = fixture<RowsFixture>("session.json");
    const messages = (rows.session_message ?? []).map((row) => {
      const { tokens: _tokens, cost: _cost, ...rest } = row.data as Record<string, unknown>;
      if (row.id === "msg_example0000000000000000a1") return { ...row, data: rest };
      if (row.id === "msg_example0000000000000000a2")
        return { ...row, data: { ...rest, cost: 0.25 } };

      return row;
    });
    buildStore(source, fixture<SchemaFixture>("schema.json"), {
      ...rows,
      session_message: messages,
    });
    const document = await read(locate(source));
    const steps = document.trajectory.trajectories[0]?.steps ?? [];
    expect(steps[1]?.metrics).toBeUndefined();
    expect(steps[2]?.metrics).toEqual({ cost_usd: 0.25 });

    const files = await write(document, PROFILE, { home: target, workspace: WORKSPACE });
    const written = tableRows(files.paths[0] ?? "", "session_message", "seq");
    const dataOf = (id: string): Record<string, unknown> =>
      JSON.parse(String(written.find((row) => row.id === id)?.data)) as Record<string, unknown>;
    const first = dataOf("msg_example0000000000000000a1");
    expect(["tokens" in first, "cost" in first]).toEqual([false, false]);
    const second = dataOf("msg_example0000000000000000a2");
    expect(["tokens" in second, second.cost]).toEqual([false, 0.25]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A compaction row read as running holds the summary so far and no usage (2.6.7): it is written back in that
// shape, and a record naming a state the store lacks is refused by its path.
// The rows' bytes are the round-trip law of this store (the first test above), so the keys are pinned in the store's
// order, not compared as values.
test("a running compaction row is written back running without usage, its keys in the store's order, and a state word the store lacks takes the record whole", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-running-compaction-"));
  const source = join(root, "source");
  const target = join(root, "target");
  try {
    const rows = fixture<RowsFixture>("session.json");
    const messages = (rows.session_message ?? []).map((row) => {
      if (row.id !== "msg_example0000000000000000c1") return row;

      const {
        model: _model,
        tokens: _tokens,
        cost: _cost,
        ...rest
      } = row.data as Record<string, unknown>;

      return { ...row, data: { ...rest, status: "running" } };
    });
    buildStore(source, fixture<SchemaFixture>("schema.json"), {
      ...rows,
      session_message: messages,
    });
    const document = await read(locate(source));
    const steps = document.trajectory.trajectories[0]?.steps ?? [];
    const compaction = steps.findIndex(
      (step) => verbatimExtension("step", step)?.record.status === "running",
    );
    expect(steps[compaction]?.metrics).toBeUndefined();
    expect(steps[compaction]?.compaction?.summary).toBeDefined();

    const files = await write(document, PROFILE, { home: target, workspace: WORKSPACE });
    const written = tableRows(files.paths[0] ?? "", "session_message", "seq");
    const data = JSON.parse(
      String(written.find((row) => row.id === "msg_example0000000000000000c1")?.data),
    ) as Record<string, unknown>;
    expect(Object.keys(data)).toEqual(["metadata", "time", "status", "reason", "summary"]);
    expect(data.status).toBe("running");

    const queued = {
      ...document,
      trajectory: {
        ...document.trajectory,
        trajectories: document.trajectory.trajectories.map((entry, index) =>
          index === 0
            ? {
                ...entry,
                steps: entry.steps.map((step, at) => {
                  if (at !== compaction) return step;

                  const payload = step.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {};
                  const record = (payload.record ?? {}) as Record<string, unknown>;

                  return {
                    ...step,
                    extensions: {
                      [VERBATIM_EXTENSION_NAMESPACE]: {
                        ...payload,
                        record: { ...record, status: "queued" },
                      },
                    },
                  };
                }),
              }
            : entry,
        ),
      },
    };
    // A state word the record schema lacks takes the record whole, and the map with it (its one namespace).
    expect(refusedPaths(await refusalOf(queued, join(root, "queued")))).toEqual([
      `steps[${compaction}].extensions`,
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The record's own keys describe the call as read, its input included: an edited call is rendered from the ATIF
// alone, so a stale patch never rides along, while an unchanged call keeps them.
test("an edited call's input drops the record's metadata, and an unchanged call keeps it", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-metadata-"));
  const source = join(root, "source");
  const target = join(root, "target");
  try {
    buildStore(source, fixture<SchemaFixture>("schema.json"), fixture<RowsFixture>("session.json"));
    const document = await read(locate(source));
    const [entry] = document.trajectory.trajectories;
    if (entry === undefined) throw new Error("the fixture has no trajectory");

    const steps = entry.steps.map((step) =>
      step.actions === undefined
        ? step
        : {
            ...step,
            actions: step.actions.map((action) =>
              action.action_id === "call_edit_1"
                ? { ...action, arguments: { ...action.arguments, newString: "the edited note" } }
                : action,
            ),
          },
    );
    const edited = {
      blobs: document.blobs,
      trajectory: { ...document.trajectory, trajectories: [{ ...entry, steps }] },
    };
    const files = await write(edited, PROFILE, { home: target, workspace: WORKSPACE });
    const parts = tableRows(files.paths[0] ?? "", "session_part", "message_id, ordinal");
    const stateOf = (callId: string) =>
      (
        JSON.parse(String(parts.find((row) => row.call_id === callId)?.data)) as {
          state: Record<string, unknown>;
        }
      ).state;
    expect(Object.keys(stateOf("call_edit_1"))).toEqual(["status", "input", "content"]);
    expect(stateOf("call_edit_1")).toMatchObject({ input: { newString: "the edited note" } });
    expect(stateOf("call_read_1")).toMatchObject({ metadata: { truncated: false } });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The record's metadata is the tool's own (an edit's patch): a call renamed to another tool is another call, so
// it is rendered from the ATIF alone, while the call with its tool unchanged keeps the metadata.
test("a call renamed to another tool drops the record's metadata, its state keys in the store's order, and a call under its own tool keeps it", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-renamed-"));
  const source = join(root, "source");
  const target = join(root, "target");
  try {
    buildStore(source, fixture<SchemaFixture>("schema.json"), fixture<RowsFixture>("session.json"));
    const document = await read(locate(source));
    const [entry] = document.trajectory.trajectories;
    if (entry === undefined) throw new Error("the fixture has no trajectory");

    const steps = entry.steps.map((step) =>
      step.actions === undefined
        ? step
        : {
            ...step,
            actions: step.actions.map((action) =>
              action.action_id === "call_edit_1" ? { ...action, name: "read" } : action,
            ),
          },
    );
    const renamed = {
      blobs: document.blobs,
      trajectory: { ...document.trajectory, trajectories: [{ ...entry, steps }] },
    };
    const files = await write(renamed, PROFILE, { home: target, workspace: WORKSPACE });
    const parts = tableRows(files.paths[0] ?? "", "session_part", "message_id, ordinal");
    const dataOf = (callId: string) =>
      JSON.parse(String(parts.find((row) => row.call_id === callId)?.data)) as {
        name: string;
        state: Record<string, unknown>;
      };
    expect(dataOf("call_edit_1").name).toBe("read");
    expect(Object.keys(dataOf("call_edit_1").state)).toEqual(["status", "input", "content"]);
    expect(dataOf("call_read_1").state).toMatchObject({ metadata: { truncated: false } });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a call recorded running that now carries an output is stored completed", async () => {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-running-"));
  try {
    const steps = FRESH_TRAJECTORY.trajectories[0]?.steps ?? [];
    const running = steps.map((step, index) =>
      index === 1
        ? {
            ...step,
            actions: (step.actions ?? []).map((action) => ({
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
          }
        : step,
    );
    const document: SessionDocument = {
      blobs: FRESH.blobs,
      trajectory: {
        ...FRESH_TRAJECTORY,
        trajectories: FRESH_TRAJECTORY.trajectories.map((entry) => ({ ...entry, steps: running })),
      },
    };
    const files = await write(document, PROFILE, { home, workspace: WORKSPACE });
    const row = tableRows(files.paths[0] ?? "", "session_part", "message_id, ordinal").find(
      (part) => part.call_id === "call_shell_1",
    );
    const data = JSON.parse(String(row?.data)) as { state: { status: string; content?: unknown } };
    expect(data.state.status).toBe("completed");
    expect(data.state.content).toEqual([{ type: "text", text: "hi" }]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// 2.6.7 has these keys optional on a row: a text part's native replay data, a tool part's executed flag, an
// assistant row's finish and rawFinish each on its own, a compaction row's metadata in every state and its model,
// a user row's files list, and an attachment's description and mention. An unchanged row comes back byte for byte,
// each of them present or absent as it was.
test("to(from(s)) keeps every optional row key as read: native, executed, finish and rawFinish apart, compaction metadata and model, files and an attachment's own keys", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-optional-"));
  const source = join(root, "source");
  const target = join(root, "target");
  try {
    const rows = withRows(
      (row) => {
        const data = dataOf(row);
        switch (row.id) {
          case "msg_example0000000000000000u1": {
            const { files: _files, ...rest } = data;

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
            const { rawFinish: _raw, ...rest } = data;

            return { ...row, data: rest };
          }
          case "msg_example0000000000000000a2": {
            const { finish: _finish, rawFinish: _raw, ...rest } = data;
            const { cost, tokens, ...before } = rest;

            return { ...row, data: { ...before, rawFinish: "provider-stop", cost, tokens } };
          }
          case "msg_example0000000000000000c0":
            return { ...row, data: { metadata: { origin: "manual" }, ...data } };
          case "msg_example0000000000000000c1": {
            const { model: _model, ...rest } = data;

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
          const { executed: _executed, ...rest } = data;

          return { ...row, data: rest };
        }

        return row;
      },
    );
    const sourceDb = buildStore(source, fixture<SchemaFixture>("schema.json"), rows);
    const document = await read(locate(source));
    const files = await write(document, PROFILE, { home: target, workspace: WORKSPACE });
    for (const [table, order] of TABLES) {
      expect(tableRows(files.paths[0] ?? "", table, order), table).toEqual(
        tableRows(sourceDb, table, order),
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A completed compaction row's model, credential, and native data are that state's alone (2.6.7): a step edited
// into a failed or a running compaction takes none of them along, while the row's metadata comes back in any state.
test("a completed compaction edited into a failed one keeps the row's metadata and none of the completed-only fields, and its record restated running is refused while it keeps them", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-compaction-state-"));
  const source = join(root, "source");
  try {
    const rows = withRows((row) =>
      row.id === "msg_example0000000000000000c1"
        ? { ...row, data: { ...dataOf(row), credentialID: "cred_1", native: { cache: "x" } } }
        : row,
    );
    buildStore(source, fixture<SchemaFixture>("schema.json"), rows);
    const document = await read(locate(source));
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
            trajectories: [
              { ...entry, steps: entry.steps.map((own, index) => (index === at ? step : own)) },
            ],
          },
        },
        PROFILE,
        { home: join(root, name), workspace: WORKSPACE },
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
    const { metrics: _metrics, ...unmetered } = completed;
    const restated = (own: JsonObject): Step => ({
      ...unmetered,
      extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { ...payload, record: own } },
    });
    const refused = await edited(restated({ ...record, status: "running" }), "restated").then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(refusedPaths(refused)).toEqual([`steps[${at}].extensions`]);
    const {
      model: _model,
      credentialID: _credential,
      native: _native,
      cost: _cost,
      tokens: _tokens,
      ...bare
    } = record;
    const running = await written(restated({ ...bare, status: "running" }), "running");
    expect(Object.keys(running)).toEqual(["metadata", "time", "status", "reason", "summary"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A step with no start time takes the session's creation for its row and its data alike: one time, from one
// source, so the row never says one instant while its data says the epoch.
test("a step without a start time takes the session's creation for the row and the data in it", async () => {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-no-start-"));
  try {
    const steps = FRESH_TRAJECTORY.trajectories[0]?.steps ?? [];
    const edited = steps.map((step, index) => {
      if (index > 1) return step;

      const { start_time: _start, ...rest } = step;

      return rest;
    });
    const document: SessionDocument = {
      blobs: FRESH.blobs,
      trajectory: {
        ...FRESH_TRAJECTORY,
        trajectories: FRESH_TRAJECTORY.trajectories.map((entry) => ({ ...entry, steps: edited })),
      },
    };
    const files = await write(document, PROFILE, { home, workspace: WORKSPACE });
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
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// A model's variant is the record's for the model it read (the harness writes none of its own): a step moved to
// another model takes no stale variant along, while a step still on its model keeps it.
test("a step moved to another model drops the record's variant, and one still on its model keeps it", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-variant-"));
  const source = join(root, "source");
  const target = join(root, "target");
  try {
    buildStore(source, fixture<SchemaFixture>("schema.json"), fixture<RowsFixture>("session.json"));
    const document = await read(locate(source));
    const [entry] = document.trajectory.trajectories;
    if (entry === undefined) throw new Error("the fixture has no trajectory");

    const steps = entry.steps.map((step, index) =>
      index === 1 ? { ...step, model: { ...step.model, name: "other-model" } } : step,
    );
    const files = await write(
      {
        blobs: document.blobs,
        trajectory: { ...document.trajectory, trajectories: [{ ...entry, steps }] },
      },
      PROFILE,
      { home: target, workspace: WORKSPACE },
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
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A metrics record equal to what its own row reads back passes whatever its shape; a key with no column beside it
// is refused by its path alone, so the one drop leaves the row's own reading.
test("a key with no column beside a row's own cost-only reading is refused by its path alone", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-cost-only-"));
  const source = join(root, "source");
  try {
    const rows = withRows((row) => {
      if (row.id !== "msg_example0000000000000000a2") return row;

      const { tokens: _tokens, cost: _cost, ...rest } = dataOf(row);

      return { ...row, data: { ...rest, cost: 0.25 } };
    });
    buildStore(source, fixture<SchemaFixture>("schema.json"), rows);
    const document = await read(locate(source));
    const [entry] = document.trajectory.trajectories;
    if (entry === undefined) throw new Error("the fixture has no trajectory");

    expect(entry.steps[2]?.metrics).toEqual({ cost_usd: 0.25 });
    const steps = entry.steps.map((step, index) =>
      index === 2 ? { ...step, metrics: { ...step.metrics, duration_ms: 5 } } : step,
    );
    const timed = {
      blobs: document.blobs,
      trajectory: { ...document.trajectory, trajectories: [{ ...entry, steps }] },
    };
    const named = refusedPaths(await refusalOf(timed, join(root, "timed")));
    expect(named).toEqual(["steps[2].metrics.duration_ms"]);
    const dropped = { ...timed, trajectory: withoutFields(timed.trajectory, named) };
    const files = await write(dropped, PROFILE, {
      home: join(root, "less"),
      workspace: WORKSPACE,
    });
    const back = await read(locate(join(root, "less"), files.sessionId));
    expect(back.trajectory.trajectories[0]?.steps[2]?.metrics).toEqual({ cost_usd: 0.25 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The store's rows, read, edited by `edit`, and written again: the source and target database paths, for a row
// by row comparison.
async function rewritten(
  rows: RowsFixture,
  root: string,
  edit: (document: SessionDocument) => SessionDocument = (document) => document,
): Promise<{ readonly source: string; readonly target: string }> {
  const source = buildStore(join(root, "source"), fixture<SchemaFixture>("schema.json"), rows);
  const document = await read(locate(join(root, "source")));
  const files = await write(edit(document), PROFILE, {
    home: join(root, "target"),
    workspace: WORKSPACE,
  });

  return { source, target: files.paths[0] ?? "" };
}

function expectSameRows(source: string, target: string): void {
  for (const [table, order] of TABLES) {
    expect(tableRows(target, table, order), table).toEqual(tableRows(source, table, order));
  }
}

// The written data of a message row, part row (by call id or by message and ordinal), or the session's model.
function writtenData(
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

function editStep(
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

function stepWithId(id: string): (step: Step) => boolean {
  return (step) => verbatimExtension("step", step)?.record.id === id;
}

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

const editText = (step: Step): Step => ({
  ...step,
  content: (step.content ?? []).map((part, index) =>
    index === 0 && part.type === "text" ? { ...part, text: `${part.text} (edited)` } : part,
  ),
});
const renameCall =
  (id: string) =>
  (step: Step): Step => ({
    ...step,
    actions: (step.actions ?? []).map((action) =>
      action.action_id === id ? { ...action, name: `${action.name}-renamed` } : action,
    ),
  });

// One of 2.6.7's optional row keys: where the fixture row gets it (`seed`), the edit that changes the value the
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
}

function seedMessage(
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

const messageRow = (id: string) => (row: Record<string, unknown>) => row.id === id;
const callRow = (id: string) => (row: Record<string, unknown>) => row.call_id === id;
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
    name: "a text part's native data goes with an edited text",
    seed: seedPart(partRow(A1, 0), (data) => ({ ...data, native: { signature: "abc" } })),
    change: (document) => editStep(document, stepWithId(A1), editText),
    table: "session_part",
    pick: partRow(A1, 0),
    keys: [["native"]],
    bound: true,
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
    seed: (rows) => rows,
    change: (document) => editStep(document, stepWithId(A1), renameCall("call_read_1")),
    table: "session_part",
    pick: callRow("call_read_1"),
    keys: [["state", "metadata"]],
    bound: true,
  },
  {
    name: "a tool part's native data and state metadata go with a changed call id",
    seed: seedPart(callRow("call_read_1"), (data) => ({ ...data, native: { id: "toolu_1" } })),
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
  },
];

function at(data: Record<string, unknown>, key: readonly string[]): unknown {
  return key.reduce<unknown>(
    (value, name) =>
      isJsonObject(value) || Array.isArray(value)
        ? (value as Record<string, unknown>)[name]
        : undefined,
    data,
  );
}

// The law behind every optional key of 2.6.7's rows: an unchanged row comes back byte for byte, key order included,
// and a key the store binds to a value goes with that value's edit while an annotation it binds to nothing rides on
// any edit. One unchanged and one changed case per key.
test.each(OWN_KEYS.map((own) => [own.name, own] as const))("%s", async (_name, own) => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-own-key-"));
  try {
    const rows = own.seed(fixture<RowsFixture>("session.json"));
    const unchanged = await rewritten(rows, join(root, "unchanged"));
    expectSameRows(unchanged.source, unchanged.target);
    const changed = await rewritten(rows, join(root, "changed"), own.change);
    for (const key of own.keys) {
      const seeded = at(writtenData(unchanged.source, own.table, own.pick), key);
      expect(seeded, `the seed must put ${key.join(".")} on the row`).toBeDefined();
      const written = at(writtenData(changed.target, own.table, own.pick), key);
      if (own.bound) {
        expect(written, key.join(".")).toBeUndefined();
      } else {
        expect(written, key.join(".")).toEqual(seeded);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The writer joins a retained record to its part by identity, never by position: the surviving attachment keeps its
// own description after its neighbour is deleted, an edited text drops the native data of the text it replaced, and
// a renamed call drops its native data while the call left alone keeps its own.
test("a deleted neighbour's record never stands in: the surviving attachment, an edited text, and a renamed call each carry their own keys alone", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-identity-"));
  try {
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
    const { target } = await rewritten(rows, root, edited);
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
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A store may hold a row's keys in an order other than the one this writer would pick, at any depth: an unchanged
// row, state, time, model, or attachment comes back in that order, since what equals the stored object is the
// stored object as read.
test("unchanged rows come back with their keys in the store's order at every depth, whatever it was", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-key-order-"));
  try {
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
    const { source, target } = await rewritten(rows, root);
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
    expect(Object.keys(read)).toEqual([
      "type",
      "id",
      "name",
      "executed",
      "native",
      "state",
      "time",
    ]);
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
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The walk and the writer judge a row's own usage by one rule: carried counts equal to what the row reads as, an
// explicit zero of a count the columns cannot hold set aside and named by its path.
test("a cost-only reading writes the usage as read; an empty extensions map and a zero count beside it are each named alone", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-cost-only-"));
  try {
    const rows = withRows((row) => {
      if (row.id !== "msg_example0000000000000000a2") return row;

      const { tokens: _tokens, cost: _cost, ...rest } = dataOf(row);

      return { ...row, data: { ...rest, cost: 0.25 } };
    });
    buildStore(join(root, "source"), fixture<SchemaFixture>("schema.json"), rows);
    const document = await read(locate(join(root, "source")));
    // An empty extensions map is refused by its path (the shared leaf check: no store carries one); dropped, the
    // cost-only usage writes back as read.
    const withExtensions = editStep(
      document,
      stepWithId("msg_example0000000000000000a2"),
      (step) => ({
        ...step,
        metrics: { cost_usd: 0.25, extensions: {} },
      }),
    );
    const mapNamed = refusedPaths(await refusalOf(withExtensions, join(root, "ext-refused")));
    expect(mapNamed).toEqual(["steps[2].metrics.extensions"]);
    const files = await write(
      { ...withExtensions, trajectory: withoutFields(withExtensions.trajectory, mapNamed) },
      PROFILE,
      { home: join(root, "ext"), workspace: WORKSPACE },
    );
    const back = await read(locate(join(root, "ext"), files.sessionId));
    expect(back.trajectory.trajectories[0]?.steps[2]?.metrics).toEqual({ cost_usd: 0.25 });

    const withZero = editStep(document, stepWithId("msg_example0000000000000000a2"), (step) => ({
      ...step,
      metrics: { cost_usd: 0.25, cache_read_tokens: 0 },
    }));
    const named = refusedPaths(await refusalOf(withZero, join(root, "zero")));
    expect(named).toEqual(["steps[2].metrics.cache_read_tokens"]);
    const less = { ...withZero, trajectory: withoutFields(withZero.trajectory, named) };
    const again = await write(less, PROFILE, { home: join(root, "less"), workspace: WORKSPACE });
    const reduced = await read(locate(join(root, "less"), again.sessionId));
    expect(reduced.trajectory.trajectories[0]?.steps[2]?.metrics).toEqual({ cost_usd: 0.25 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The store keys a message row by its id and brands it with msg_: an idle row's id another row carries, and a step
// id outside the brand, are refused by their paths; dropped, the writer mints ids and the document writes.
test("a message id another row carries, or one outside the store's brand, is refused by its path", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-message-ids-"));
  try {
    buildStore(
      join(root, "source"),
      fixture<SchemaFixture>("schema.json"),
      fixture<RowsFixture>("session.json"),
    );
    const document = await read(locate(join(root, "source")));
    const withRecord = (step: Step, patch: (record: JsonObject) => JsonObject): Step => {
      const payload = step.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {};
      const record = (payload.record ?? {}) as JsonObject;

      return {
        ...step,
        extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { ...payload, record: patch(record) } },
      };
    };
    const idleOwner = (step: Step): boolean =>
      Array.isArray(verbatimExtension("step", step)?.record.idle);
    const steps = document.trajectory.trajectories[0]?.steps ?? [];
    const owner = steps.findIndex(idleOwner);
    const duplicate = editStep(
      document,
      (step) => step === steps[owner],
      (step) =>
        withRecord(step, (record) => ({
          ...record,
          idle: (record.idle as JsonObject[]).map((idle, index) =>
            index === 0 ? { ...idle, id: "msg_example0000000000000000u1" } : idle,
          ),
        })),
    );
    expect(refusedPaths(await refusalOf(duplicate, join(root, "duplicate")))).toEqual([
      `steps[${owner}].extensions[${NAMESPACE}].record.idle[0].id`,
    ]);

    const branded = editStep(document, stepWithId(A1), (step) =>
      withRecord(step, (record) => ({ ...record, id: "evt_example00000000000000001" })),
    );
    const named = refusedPaths(await refusalOf(branded, join(root, "branded")));
    expect(named).toEqual([`steps[1].extensions[${NAMESPACE}].record.id`]);
    const less = { ...branded, trajectory: withoutFields(branded.trajectory, named) };
    const files = await write(less, PROFILE, { home: join(root, "less"), workspace: WORKSPACE });
    const ids = tableRows(files.paths[0] ?? "", "session_message", "seq").map((row) =>
      String(row.id),
    );
    expect(ids.every((id) => id.startsWith("msg_"))).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The session row's model carries a variant (2.6.7) the agent's model has no field for: it comes back while the
// agent's model is the one the row read, and goes with a moved model.
test("a session's model variant rides while the agent's model is the row's, and goes with a moved model", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-session-variant-"));
  try {
    const rows = fixture<RowsFixture>("session.json");
    const sessions = (rows.session_v2 ?? []).map((row) => {
      if (row.parent_id !== null) return row;

      const model = JSON.parse(String(row.model)) as JsonObject;

      return { ...row, model: JSON.stringify({ ...model, variant: "high" }) };
    });
    const seeded = { ...rows, session_v2: sessions };
    const unchanged = await rewritten(seeded, join(root, "unchanged"));
    expectSameRows(unchanged.source, unchanged.target);
    const moved = await rewritten(seeded, join(root, "moved"), (document) =>
      editAgentModel(document, "other-model"),
    );
    const model = writtenData(moved.target, "session_v2", (row) => row.parent_id === null);
    expect(model).toEqual({ id: "other-model", providerID: model.providerID });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A call with neither a start time nor a record takes its part row's creation, the message's when the row has
// none either: the part's data and the row agree.
test("a call with no start and no record is created with its part row, at the message's time", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-call-time-"));
  try {
    buildStore(
      join(root, "source"),
      fixture<SchemaFixture>("schema.json"),
      fixture<RowsFixture>("session.json"),
    );
    const document = await read(locate(join(root, "source")));
    const timeless = editStep(document, stepWithId(A1), (step) => ({
      ...step,
      actions: (step.actions ?? []).map((action) => {
        const { start_time: _start, end_time: _end, extensions: _record, ...rest } = action;

        return rest;
      }),
    }));
    const files = await write(timeless, PROFILE, {
      home: join(root, "target"),
      workspace: WORKSPACE,
    });
    const part = tableRows(files.paths[0] ?? "", "session_part", "message_id, ordinal").find(
      (row) => row.call_id === "call_read_1",
    );
    const message = tableRows(files.paths[0] ?? "", "session_message", "seq").find(
      (row) => row.id === A1,
    );
    const data = JSON.parse(String(part?.data)) as { time: { created: number } };
    expect(data.time.created).toBe(Number(message?.time_created));
    expect(Number(part?.time_created)).toBe(Number(message?.time_created));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// 2.6.7 may store a user file as a reference to its blob directory (media:<sha256>, the bytes at <data>/blobs/<hash>):
// the reader takes the bytes from that file, the reference stays under the record and is refused by its path (its
// store behavior in a default run is unmeasured), and a reference without its blob file is refused by name.
const MEDIA_BYTES = new Uint8Array(Buffer.from(SECOND_PIXEL, "base64"));
const MEDIA_HASH = createHash("sha256").update(MEDIA_BYTES).digest("hex");
const MENTION = { start: 0, end: 8, text: "@dot.png" };

// The fixture rows with U2's attachment as a media reference to MEDIA_HASH, its entry passed through `patch`.
function mediaRows(
  patch: (file: Record<string, unknown>) => Record<string, unknown> = (file) => file,
): RowsFixture {
  return withRows((row) => {
    if (row.id !== U2) return row;

    const data = dataOf(row);
    const [first] = data.files as Record<string, unknown>[];
    const { data: _bytes, ...rest } = first ?? {};

    return { ...row, data: { ...data, files: [patch({ ...rest, uri: `media:${MEDIA_HASH}` })] } };
  });
}

// The blob file the media reference names, beside the database.
function withBlob(database: string): void {
  mkdirSync(join(dirname(database), "blobs"), { recursive: true });
  writeFileSync(join(dirname(database), "blobs", MEDIA_HASH), MEDIA_BYTES);
}

test("a media reference reads its bytes from the store's blob file, is refused under the record by its path, and names its missing blob", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-media-ref-"));
  try {
    const rows = mediaRows((file) => ({ ...file, description: "a dot", mention: MENTION }));
    const home = join(root, "source");
    const database = buildStore(home, fixture<SchemaFixture>("schema.json"), rows);
    await expect(read(locate(home))).rejects.toThrow(`media:${MEDIA_HASH}`);

    withBlob(database);
    const document = await read(locate(home));
    const step = document.trajectory.trajectories[0]?.steps.find(stepWithId(U2));
    const image = step?.content?.[1];
    expect(image?.type === "image" ? image.source.digest : undefined).toBe(
      `urn:sha256:${MEDIA_HASH}`,
    );
    const named = refusedPaths(await refusalOf(document, join(root, "refused")));
    expect(named).toEqual([`steps[4].extensions[${NAMESPACE}].record.files[0].uri`]);
    const less = { ...document, trajectory: withoutFields(document.trajectory, named) };
    const files = await write(less, PROFILE, { home: join(root, "inline"), workspace: WORKSPACE });
    const written = writtenData(files.paths[0] ?? "", "session_message", messageRow(U2))
      .files as Record<string, unknown>[];
    // The attachment the dropped reference described is the one written: its bytes inline, its own keys as read.
    expect(written[0]).toEqual({
      mime: "image/png",
      source: { type: "inline" },
      name: "dot.png",
      description: "a dot",
      mention: MENTION,
      data: SECOND_PIXEL,
    });
    // The reference of an attachment the step dropped is never written, so it is nothing to refuse.
    const dropped = editStep(document, stepWithId(U2), (step) => ({
      ...step,
      content: (step.content ?? []).filter((part) => part.type === "text"),
    }));
    const gone = await write(dropped, PROFILE, { home: join(root, "gone"), workspace: WORKSPACE });
    expect(writtenData(gone.paths[0] ?? "", "session_message", messageRow(U2)).files).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A message is unchanged only when its parts are the ones its rows had, in their order: two parts swapped is a
// changed response, so the keys the store binds to the response go, and the part rows take the new order.
test("swapping a message's parts is a change: the response's bound keys go and the rows take the new order", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-swapped-parts-"));
  try {
    const rows = seedMessage(A1, (data) => ({ ...data, credentialID: "cred_1" }))(
      fixture<RowsFixture>("session.json"),
    );
    const { target } = await rewritten(rows, root, (document) =>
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
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A row of a kind the reader has no part for (a reasoning row, 2.6.7) is a data part whose payload is the row's;
// its native replay data describes the text the row had, so beside an edited text the walk refuses it by its path,
// as a text part's goes with its text, and the row unchanged comes back byte for byte.
test("a reasoning row's native replay data is refused beside an edited text, and rides on the text as read", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-reasoning-"));
  try {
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
    const unchanged = await rewritten(seeded, join(root, "unchanged"));
    expectSameRows(unchanged.source, unchanged.target);

    const document = await read(locate(join(root, "unchanged", "source")));
    const edited = editStep(document, stepWithId(A1), (step) => ({
      ...step,
      content: (step.content ?? []).map((part) =>
        part.type === "data" ? { ...part, data: { ...part.data, text: "Edited." } } : part,
      ),
    }));
    const named = refusedPaths(await refusalOf(edited, join(root, "refused")));
    expect(named).toEqual(["steps[1].content[2].data.native"]);
    const less = { ...edited, trajectory: withoutFields(edited.trajectory, named) };
    const files = await write(less, PROFILE, { home: join(root, "less"), workspace: WORKSPACE });
    expect(writtenData(files.paths[0] ?? "", "session_part", partRow(A1, 2))).toEqual({
      type: "reasoning",
      text: "Edited.",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// 2.6.7 stamps a part row's update column apart from the completion mark in its data: an unchanged call keeps
// the column as recorded, and an edited end moves it.
test("an unchanged call keeps its row's update time apart from its completion mark, and an edited end moves it", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-part-updated-"));
  try {
    const rows = withRows(
      (row) => row,
      (row) => (row.call_id === "call_read_1" ? { ...row, time_updated: 1736935203250 } : row),
    );
    const unchanged = await rewritten(rows, join(root, "unchanged"));
    expectSameRows(unchanged.source, unchanged.target);
    const moved = await rewritten(rows, join(root, "moved"), (document) =>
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
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The walk holds every retained record to the reader's shape: a files entry that is no object fails the record
// schema, so the record goes whole (the map with it, its one namespace) rather than meeting the writer.
test("a files entry of the record that is no object takes the record whole", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-file-record-"));
  try {
    buildStore(
      join(root, "source"),
      fixture<SchemaFixture>("schema.json"),
      fixture<RowsFixture>("session.json"),
    );
    const document = await read(locate(join(root, "source")));
    const broken = editStep(document, stepWithId(U2), (step) => {
      const payload = step.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {};
      const record = (payload.record ?? {}) as JsonObject;

      return {
        ...step,
        extensions: {
          [VERBATIM_EXTENSION_NAMESPACE]: { ...payload, record: { ...record, files: [null] } },
        },
      };
    });
    const named = refusedPaths(await refusalOf(broken, join(root, "refused")));
    expect(named).toEqual(["steps[4].extensions"]);
    const less = { ...broken, trajectory: withoutFields(broken.trajectory, named) };
    await write(less, PROFILE, { home: join(root, "less"), workspace: WORKSPACE });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A step whose record kept no usage has none to write back as read: its metrics are held to the columns, so an
// empty record, one with no column key, and one of a zero cost alone go whole (GAPS `atif-fields`).
test.each([
  ["empty", {}],
  ["with no column key", { duration_ms: 10 }],
  ["of a zero cost alone", { cost_usd: 0 }],
])("a fresh step's metrics %s go whole", async (_name, metrics) => {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-fresh-metrics-"));
  try {
    const [entry] = FRESH_TRAJECTORY.trajectories;
    if (entry === undefined) throw new Error("the fresh document has no trajectory");

    const steps = entry.steps.map((step, index) => (index === 1 ? { ...step, metrics } : step));
    const document = {
      blobs: new Map(),
      trajectory: { ...FRESH_TRAJECTORY, trajectories: [{ ...entry, steps }] },
    };
    expect(refusedPaths(await refusalOf(document, home))).toEqual(["steps[1].metrics"]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// A media reference is refused only for an attachment the step still carries once its own drops are made: a part
// the walk refuses whole takes its reference with it, unnamed, and the reduced step writes without the file.
test("an attachment refused whole leaves its media reference unnamed, and the reduced step writes without it", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-media-gone-"));
  try {
    const home = join(root, "source");
    withBlob(buildStore(home, fixture<SchemaFixture>("schema.json"), mediaRows()));
    const document = await read(locate(home));
    const moved = editStep(document, stepWithId(U2), (step) => ({
      ...step,
      content: [...(step.content ?? [])].reverse(),
    }));
    const retyped = editStep(document, stepWithId(U2), (step) => ({
      ...step,
      content: (step.content ?? []).map((part) =>
        part.type === "image" ? { ...part, type: "document" } : part,
      ),
    }));
    const shapes: readonly [string, SessionDocument, number][] = [
      ["moved before the text", moved, 0],
      ["retyped against its mime", retyped, 1],
    ];
    for (const [name, edited, index] of shapes) {
      const named = refusedPaths(await refusalOf(edited, join(root, `${index}-refused`)));
      expect(named, name).toEqual([`steps[4].content[${index}]`]);
      const less = { ...edited, trajectory: withoutFields(edited.trajectory, named) };
      const files = await write(less, PROFILE, {
        home: join(root, `${index}-less`),
        workspace: WORKSPACE,
      });
      expect(writtenData(files.paths[0] ?? "", "session_message", messageRow(U2)).files).toEqual(
        [],
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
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
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-no-usage-bound-"));
  try {
    const rows = seedMessage(A1, (data) => ({
      ...data,
      credentialID: "cred_1",
      native: { block: "none" },
      snapshot: { start: "snap_1" },
      retry: { attempt: 1, at: 1, error: { type: "x", message: "m" } },
    }))(withoutUsage(fixture<RowsFixture>("session.json"), [A1]));
    const { source, target } = await rewritten(rows, root);
    expectSameRows(source, target);
    expect(Object.keys(writtenData(target, "session_message", messageRow(A1)))).toEqual(
      expect.arrayContaining(["credentialID", "native", "snapshot", "retry"]),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// 2.6.7 admits a uri source beside inline bytes (prompt.ts): the source comes back as read, whatever its type.
test("an attachment's uri source comes back as read beside its inline bytes", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-uri-source-"));
  try {
    const uri = { type: "uri", uri: "file:///example.txt" };
    const rows = seedMessage(U2, (data) => ({
      ...data,
      files: (data.files as Record<string, unknown>[]).map((file) => ({ ...file, source: uri })),
    }))(fixture<RowsFixture>("session.json"));
    const { source, target } = await rewritten(rows, root);
    expectSameRows(source, target);
    const files = writtenData(target, "session_message", messageRow(U2)).files as Record<
      string,
      unknown
    >[];
    expect(files[0]?.source).toEqual(uri);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A row whose usage reads as no metrics (a cost of zero alone, or zeros throughout) comes back as read while the
// step names none, and gives the step nothing to carry: metrics added to it are held to the columns like a fresh
// step's, so an empty record, one with no column key, and a zero cost alone go whole.
test("a row whose usage reads as none comes back as read, and a step read from it is held to the columns like a fresh one", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-zero-usage-"));
  try {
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
    const { source, target } = await rewritten(rows, join(root, "unchanged"));
    expectSameRows(source, target);
    const document = await read(locate(join(root, "unchanged", "source")));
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
      const home = join(root, `${index}-${Object.keys(metrics).join("-") || "empty"}`);
      expect(refusedPaths(await refusalOf(edited, home)), JSON.stringify(metrics)).toEqual([
        `steps[${index}].metrics`,
      ]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A user row is unchanged by its time as the other rows are: an edited start renders the row in the writer's
// order, and an unchanged row keeps the store's, whatever it was.
test("a user row keeps the store's key order unchanged and takes the writer's on an edited start", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-user-order-"));
  try {
    const rows = seedMessage(U2, (data) => {
      const { time, text, ...rest } = data;

      return { text, time, ...rest };
    })(fixture<RowsFixture>("session.json"));
    const unchanged = await rewritten(rows, join(root, "unchanged"));
    expectSameRows(unchanged.source, unchanged.target);
    const changed = await rewritten(rows, join(root, "changed"), (document) =>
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
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const CHILD_SESSION = "ses_example00000000000000000child";
const CHILD_A = "msg_example00000000000000child2";

// 2.6.7 writes a message's items into the row's own `content` with part rows off, and keeps such rows from older
// stores: an unchanged row comes back as it was, items inline and no part rows; an edited one takes part rows and
// an empty `content`, as the harness writes a new message.
test("an assistant row holding its content inline comes back as read, and takes part rows once edited", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-inline-"));
  try {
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
    const unchanged = await rewritten(rows, join(root, "unchanged"));
    expectSameRows(unchanged.source, unchanged.target);
    const changed = await rewritten(rows, join(root, "changed"), (document) =>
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
    const back = await read(locate(join(root, "changed", "target")));
    const step = back.trajectory.trajectories[0]?.steps.find(stepWithId(A1));
    expect(step?.content?.[0]).toMatchObject({ type: "text", text: "Reading it. (edited)" });
    expect(step?.actions?.map((action) => action.action_id)).toEqual(["call_read_1"]);

    // A call's times are part of its identity: an edited start takes the message off its inline content, the
    // part row carries the new time, and it reads back edited.
    const started = "2025-01-15T09:20:02.900Z";
    const timed = await rewritten(rows, join(root, "timed"), (document) =>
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
    const timedBack = await read(locate(join(root, "timed", "target")));
    const timedStep = timedBack.trajectory.trajectories[0]?.steps.find(stepWithId(A1));
    expect(timedStep?.actions?.[0]?.start_time).toBe(started);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A forked session's usage columns start at zero while its copied messages carry their usage (2.6.7 projector),
// so the columns are no sum of the steps: they come back as read, moved by what a step's usage changed, a
// deleted step's usage coming off, and never below zero.
test("a session's usage columns come back as read, moved by what the steps' usage changed, never below zero", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-fork-usage-"));
  try {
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
    const unchanged = await rewritten(rows, join(root, "unchanged"));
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
    const changed = await rewritten(rows, join(root, "changed"), shiftInput(10));
    expect(usageOf(changed.target, CHILD_SESSION)).toEqual([10, 0, 0, 0]);
    // The fork's columns stand at zero: an edit down of its copied usage stops there.
    const floored = await rewritten(rows, join(root, "floored"), shiftInput(-10));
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
    const forkless = await rewritten(rows, join(root, "forkless"), withoutStep(CHILD_A));
    expect(usageOf(forkless.target, CHILD_SESSION)).toEqual([0, 0, 0, 0]);
    const rootless = await rewritten(
      rows,
      join(root, "rootless"),
      withoutStep("msg_example0000000000000000a2"),
    );
    // The root read 5380 input, 130 output, and 300 cache-read tokens; a2 carried 1100, 25, and 200 of them.
    expect(usageOf(rootless.target, "ses_example000000000000000000root")).toEqual([
      4280, 105, 100, 0,
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The reader keeps the digest of the bytes a media reference resolved to beside the reference, so once the
// reference is dropped the entry still names its attachment: new bytes under the same mime and name take no
// description or mention of the old.
test("an attachment's record is matched by its bytes once its media reference is dropped, never by mime and name alone", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-media-identity-"));
  try {
    const rows = mediaRows((file) => ({ ...file, description: "a dot", mention: MENTION }));
    const home = join(root, "source");
    withBlob(buildStore(home, fixture<SchemaFixture>("schema.json"), rows));
    const document = await read(locate(home));
    const named = refusedPaths(await refusalOf(document, join(root, "refused")));
    const less = { ...document, trajectory: withoutFields(document.trajectory, named) };
    const other = new Uint8Array(Buffer.from(PIXEL_BYTES, "base64"));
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
      { home: join(root, "swapped"), workspace: WORKSPACE },
    );
    const [written] = writtenData(files.paths[0] ?? "", "session_message", messageRow(U2))
      .files as Record<string, unknown>[];
    expect(written).toEqual({
      data: PIXEL_BYTES,
      mime: "image/png",
      source: { type: "inline" },
      name: "dot.png",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
