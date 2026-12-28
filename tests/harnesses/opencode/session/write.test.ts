// The two round trips the writer owes: a store read and written back is the same rows (the project id aside,
// which the harness derives by a scheme of its own), and a document written and read back is the same document
// plus verbatim's namespace. A column the writer invents or drops, or a data key it reorders, shows up here as
// a row diff before a resume of the written session would fail.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseAtifV2 } from "../../../../src/atif/read.ts";
import {
  type AtifTrajectory,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/records.ts";
import { writeAtifV2 } from "../../../../src/atif/write.ts";
import { HARNESS_NAME, SESSION_TITLE } from "../../../../src/harnesses/opencode/records.ts";
import { locate } from "../../../../src/harnesses/opencode/session/locate.ts";
import { read } from "../../../../src/harnesses/opencode/session/read.ts";
import { databasePath } from "../../../../src/harnesses/opencode/session/util.ts";
import { write } from "../../../../src/harnesses/opencode/session/write.ts";
import type { SessionDocument } from "../../../../src/harnesses/records.ts";
import type { Profile } from "../../../../src/profile/records.ts";
import { ACTION_REFUSALS } from "../refusals.ts";
import {
  buildStore,
  fixture,
  type RowsFixture,
  type SchemaFixture,
  stripNamespace,
  tableRows,
} from "./store.ts";

const WORKSPACE = "/home/example/project";
const TABLES: readonly [string, string][] = [
  ["project", "worktree"],
  ["session_v2", "time_created, id"],
  ["session_message", "session_id, seq"],
  ["session_part", "message_id, ordinal"],
  ["event_sequence", "aggregate_id"],
];
const PROFILE = fixture<Profile>("profile.json");

/** A document a user could hand to `to` with no extension of ours on it. */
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
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            reasoning_tokens: 0,
            cost_usd: 0,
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
          actions: [],
          metrics: {
            input_tokens: 520,
            output_tokens: 2,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            reasoning_tokens: 0,
            cost_usd: 0,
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

/** The project id is the harness's own digest; every other project column must come back. */
function blankProject(row: Record<string, unknown>): Record<string, unknown> {
  if ("project_id" in row) return { ...row, project_id: "" };
  if ("worktree" in row) return { ...row, id: "" };

  return row;
}

test("to(from(s)) writes the fixture rows back byte for byte, the project id aside", async () => {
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
      expect(tableRows(files.paths[0] ?? "", table, order).map(blankProject)).toEqual(
        tableRows(sourceDb, table, order).map(blankProject),
      );
    }

    expect(tableRows(files.paths[0] ?? "", "migration", "rowid").map((row) => row.id)).toEqual([
      ...fixture<SchemaFixture>("schema.json").migrations,
    ]);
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

test("a write refused after the store was created leaves a fresh home empty, and an existing home's store intact", async () => {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-refused-"));
  try {
    const [entry] = FRESH_TRAJECTORY.trajectories;
    if (entry === undefined) throw new Error("the fresh document is short");

    // A stop reason the store lacks is refused while the rows are built, after the store exists.
    const refused: SessionDocument = {
      blobs: new Map(),
      trajectory: {
        ...FRESH_TRAJECTORY,
        trajectories: [
          {
            ...entry,
            steps: entry.steps.map((step) =>
              step.source === "agent" ? { ...step, stop_reason: "cancelled" } : step,
            ),
          },
        ],
      },
    };
    await expect(write(refused, PROFILE, { home, workspace: WORKSPACE })).rejects.toThrow(
      `${HARNESS_NAME} refuses trajectories[0].steps[1].stop_reason: stop reason "cancelled" has no finish in the store`,
    );
    expect(existsSync(databasePath(home))).toBe(false);
    expect(existsSync(join(home, ".local"))).toBe(false);

    // A home named with a trailing slash keeps the home itself.
    await expect(
      write(refused, PROFILE, { home: `${home}/`, workspace: WORKSPACE }),
    ).rejects.toThrow(
      `${HARNESS_NAME} refuses trajectories[0].steps[1].stop_reason: stop reason "cancelled" has no finish in the store`,
    );
    expect(existsSync(home)).toBe(true);
    expect(existsSync(join(home, ".local"))).toBe(false);

    // A directory that stood before the write stays; only what the write made goes.
    mkdirSync(join(home, ".local", "share"), { recursive: true });
    await expect(write(refused, PROFILE, { home, workspace: WORKSPACE })).rejects.toThrow(
      `${HARNESS_NAME} refuses trajectories[0].steps[1].stop_reason: stop reason "cancelled" has no finish in the store`,
    );
    expect(existsSync(join(home, ".local", "share"))).toBe(true);
    expect(existsSync(join(home, ".local", "share", "opencode"))).toBe(false);

    // The same document again is refused once the store exists, by the session id it already holds.
    const files = await write(FRESH, PROFILE, { home, workspace: WORKSPACE });
    await expect(write(refused, PROFILE, { home, workspace: WORKSPACE })).rejects.toThrow(
      `${HARNESS_NAME} refuses trajectories[0].trajectory_id: session ses_fresh00000000000000000000001 is already in`,
    );
    const back = await read(locate(home, files.sessionId));
    expect(back.trajectory.trajectories).toHaveLength(1);
    expect(tableRows(files.paths[0] ?? "", "session_v2", "id")).toHaveLength(1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("an agent step with no model name anywhere, or an empty provider, is refused by name: the harness decodes neither", async () => {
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
      "opencode refuses trajectories[0].steps[1].model: the store holds no model named undefined",
    );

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
    await expect(write(emptyProvider, PROFILE, { home, workspace: WORKSPACE })).rejects.toThrow(
      'opencode refuses trajectories[0].trajectory.agent.model: the store holds no model named "example-model" under provider ""',
    );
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
    await expect(write(FRESH, PROFILE, { home, workspace: WORKSPACE })).rejects.toThrow(
      `${HARNESS_NAME} refuses trajectories[0].trajectory_id: session ses_fresh00000000000000000000001 is already in`,
    );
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
    await expect(write(twoRoots, PROFILE, { home, workspace: WORKSPACE })).rejects.toThrow(
      `${HARNESS_NAME} refuses trajectories: an OpenCode session is one root trajectory; the document has 2`,
    );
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
    expect(first.time).toEqual({
      created: 1736935202250,
      firstToken: 1736935202200,
      streamed: 1736935202400,
      completed: 1736935203750,
    });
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

for (const { name, edit, says } of ACTION_REFUSALS) {
  test(`the writer refuses ${name} by name`, async () => {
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
      await expect(write(document, PROFILE, { home, workspace: WORKSPACE })).rejects.toThrow(says);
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

const REFUSED: readonly { readonly name: string; readonly step: Step; readonly says: string }[] = [
  {
    name: "a system step without a compaction",
    step: {
      source: "system",
      start_time: "2026-02-01T08:00:05.000Z",
      content: [{ type: "text", text: "note" }],
    },
    says: `${HARNESS_NAME} refuses trajectories[0].steps[3].source: a system step without a compaction has no row in this store`,
  },
  {
    name: "an agent step carrying a compaction",
    step: {
      source: "agent",
      start_time: "2026-02-01T08:00:05.000Z",
      compaction: { trigger: "auto", summary: "## Objective\n- x" },
      content: [],
      actions: [],
    },
    says: `${HARNESS_NAME} refuses trajectories[0].steps[3].compaction: only a system step may carry a compaction in this store; this one's source is agent`,
  },
];

for (const { name, step, says } of REFUSED) {
  test(`${name} is refused by name`, async () => {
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
      await expect(write(document, PROFILE, { home, workspace: WORKSPACE })).rejects.toThrow(says);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
}

test("a blob that does not hash to its digest is refused by the part's path", async () => {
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
      `${HARNESS_NAME} refuses trajectories[0].steps[0].content[1].source.digest: the blob under it does not hash to it`,
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a call with neither output nor error is stored pending with no content and no error", async () => {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-rt-pending-"));
  try {
    const steps = FRESH_TRAJECTORY.trajectories[0]?.steps ?? [];
    const edited = steps.map((step, index) =>
      index === 1
        ? {
            ...step,
            actions: (step.actions ?? []).map(
              ({ output: _output, end_time: _end, ...rest }) => rest,
            ),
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
    expect(data.state).toEqual({ status: "pending", input: { command: "printf hi" } });
  } finally {
    rmSync(home, { recursive: true, force: true });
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
              extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { record: { status: "running" } } },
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
