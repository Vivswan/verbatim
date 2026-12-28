// Edit anything the reader exposes and the writer keeps it: for each step of the fixture sessions, every scalar
// mutated alone, every optional field deleted alone, a part and an action appended and removed; each edited
// document is written to a fresh home, read back, and compared to the edit with verbatim's namespace stripped.
// A writer that let a recorded value win over an edit, invented a value for an absent one, or dropped a field
// shows up here as one named case; a foreign document with every optional field present proves the same with no
// record to fall back on. The fields the store cannot leave absent (a step's
// start time, metrics, model, agent) and the ones the writer owns (the session's version, its directory, a blob's
// digest and size) are not edited. The foreign document, once stored, is a second source, so its assistant
// error and its unanswered call get the same edits. Not covered here: the recorded project columns and
// rawFinish (under the namespace this comparison strips; write.test asserts them on the rows) and structural
// edits on system steps.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256Urn } from "../../../../src/atif/blobs.ts";
import {
  type Action,
  type AtifTrajectory,
  type Sha256Urn,
  type Step,
  type TrajectoryWithSteps,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/records.ts";
import { locate } from "../../../../src/harnesses/opencode/session/locate.ts";
import { read } from "../../../../src/harnesses/opencode/session/read.ts";
import { write } from "../../../../src/harnesses/opencode/session/write.ts";
import type { SessionDocument } from "../../../../src/harnesses/records.ts";
import type { Profile } from "../../../../src/profile/records.ts";
import { buildStore, fixture, type RowsFixture, type SchemaFixture } from "./store.ts";

const WORKSPACE = "/home/example/project";
const PROFILE = fixture<Profile>("profile.json");
const STORE_OWNED = new Set(["type", "action_id", "source", "extensions", "digest", "size_bytes"]);
const STEP_OPTIONAL = ["end_time", "stop_reason", "error"] as const;
const ACTION_OPTIONAL = ["output", "start_time", "end_time", "error"] as const;
const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC";

type Path = readonly (string | number)[];

/** One edited document and what the round trip must give back: the edit itself, a transform of it, or a refusal. */
interface Case {
  readonly name: string;
  readonly document: SessionDocument;
  readonly expected?: AtifTrajectory;
  readonly refused?: string;
}

function stripNamespace(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripNamespace);
  if (typeof value !== "object" || value === null) return value;

  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    if (key === "extensions" && !Array.isArray(inner)) {
      const kept = Object.fromEntries(
        Object.entries(inner as Record<string, unknown>).filter(
          ([name]) => name !== VERBATIM_EXTENSION_NAMESPACE,
        ),
      );
      if (Object.keys(kept).length > 0) out[key] = kept;
      continue;
    }

    out[key] = stripNamespace(inner);
  }

  return out;
}

/** Every scalar under `value`, with its path, skipping the keys the store owns. */
function scalarPaths(value: unknown, path: Path): Path[] {
  if (Array.isArray(value))
    return value.flatMap((item, index) => scalarPaths(item, [...path, index]));
  if (typeof value === "object" && value !== null) {
    return Object.entries(value).flatMap(([key, inner]) =>
      STORE_OWNED.has(key) ? [] : scalarPaths(inner, [...path, key]),
    );
  }

  return [path];
}

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && /\dZ$/.test(value) && !Number.isNaN(Date.parse(value));
}

/** One edit of a scalar: a timestamp moves later (or earlier, by `shiftMs`), a string gains a suffix, a number grows, a flag flips. */
function mutated(value: unknown, shiftMs = 1000): unknown {
  if (isTimestamp(value)) return new Date(Date.parse(value) + shiftMs).toISOString();
  if (typeof value === "string") return `${value} edited`;
  if (typeof value === "number") return value + 1;
  if (typeof value === "boolean") return !value;

  return value;
}

function valueAt(root: unknown, path: Path): unknown {
  let value = root;
  for (const key of path) value = (value as Record<string | number, unknown>)[key];

  return value;
}

function withPath(root: unknown, path: Path, edit: (value: unknown) => unknown): unknown {
  const [head, ...rest] = path;
  if (head === undefined) return edit(root);
  if (Array.isArray(root)) {
    return root.map((item, index) => (index === head ? withPath(item, rest, edit) : item));
  }

  const record = root as Record<string, unknown>;

  return { ...record, [head]: withPath(record[head], rest, edit) };
}

function withoutKey(root: unknown, path: Path): unknown {
  const parent = path.slice(0, -1);
  const key = path[path.length - 1];

  return withPath(root, parent, (value) => {
    const { [key as string]: _dropped, ...kept } = value as Record<string, unknown>;

    return kept;
  });
}

function withStep(
  document: SessionDocument,
  at: number,
  index: number,
  step: Step,
): SessionDocument {
  const trajectories = document.trajectory.trajectories.map((entry, position) =>
    position === at
      ? { ...entry, steps: entry.steps.map((own, own_index) => (own_index === index ? step : own)) }
      : entry,
  );

  return { blobs: document.blobs, trajectory: { ...document.trajectory, trajectories } };
}

function stepCases(document: SessionDocument, at: number, index: number, step: Step): Case[] {
  const label = `${document.trajectory.trajectories[at]?.trajectory_id ?? at} step ${index + 1}`;
  const cases: Case[] = [];
  for (const path of scalarPaths(step, [])) {
    const edited = withPath(step, path, mutated) as Step;
    const flipped = path.at(-1) === "errored";
    cases.push({
      name: `${label}: ${path.join(".")} edited`,
      document: withStep(document, at, index, edited),
      ...(flipped ? { refused: "errored" } : {}),
    });
    if (isTimestamp(valueAt(step, path))) {
      const earlier = withPath(step, path, (value) => mutated(value, -1000)) as Step;
      cases.push({
        name: `${label}: ${path.join(".")} moved earlier`,
        document: withStep(document, at, index, earlier),
      });
    }
  }

  for (const key of STEP_OPTIONAL) {
    if (!(key in step)) continue;

    cases.push({
      name: `${label}: ${key} deleted`,
      document: withStep(document, at, index, withoutKey(step, [key]) as Step),
    });
  }

  if (step.compaction?.summary !== undefined) {
    const edited = { ...step, compaction: { trigger: step.compaction.trigger } };
    cases.push({
      name: `${label}: compaction.summary deleted`,
      document: withStep(document, at, index, edited),
    });
  }

  (step.actions ?? []).forEach((action, position) => {
    const replace = (edited: Action): SessionDocument =>
      withStep(document, at, index, {
        ...step,
        actions: step.actions?.map((own, i) => (i === position ? edited : own)),
      });
    for (const key of ACTION_OPTIONAL) {
      if (!(key in action)) continue;

      if (key === "error") {
        const { errored: _errored, ...rest } = action;
        cases.push({
          name: `${label}: action ${action.action_id} error and errored deleted`,
          document: replace(withoutKey(rest, [key]) as Action),
        });
        cases.push({
          name: `${label}: action ${action.action_id} error deleted alone`,
          document: replace(withoutKey(action, [key]) as Action),
          refused: "marked errored without error details",
        });
        continue;
      }

      cases.push({
        name: `${label}: action ${action.action_id} ${key} deleted`,
        document: replace(withoutKey(action, [key]) as Action),
      });
    }
  });

  return cases;
}

/** The blob keys a document still refers to after an edit. */
function referencedBlobs(document: SessionDocument): Sha256Urn[] {
  return document.trajectory.trajectories
    .flatMap((entry) => entry.steps)
    .flatMap((step) => step.content ?? [])
    .flatMap((part) =>
      part.type === "image" && part.source.digest !== undefined ? [part.source.digest] : [],
    )
    .sort();
}

function userCases(document: SessionDocument, at: number, index: number, step: Step): Case[] {
  const label = `${document.trajectory.trajectories[at]?.trajectory_id ?? at} step ${index + 1}`;
  const content = step.content ?? [];
  if (!content.some((part) => part.type === "image")) return [];

  return [
    {
      name: `${label}: image deleted`,
      document: withStep(document, at, index, {
        ...step,
        content: content.filter((part) => part.type !== "image"),
      }),
    },
  ];
}

function structuralCases(document: SessionDocument, at: number, index: number, step: Step): Case[] {
  if (step.source === "user") return userCases(document, at, index, step);
  if (step.source !== "agent") return [];

  const label = `${document.trajectory.trajectories[at]?.trajectory_id ?? at} step ${index + 1}`;
  const content = step.content ?? [];
  const actions = step.actions ?? [];
  const added: Action = {
    action_id: `call_added_${index}`,
    name: "shell",
    arguments: { command: "printf added" },
    output: [{ type: "text", text: "added" }],
    start_time: step.start_time,
    end_time: step.end_time,
  };
  const cases: Case[] = [
    {
      name: `${label}: text part appended`,
      document: withStep(document, at, index, {
        ...step,
        content: [...content, { type: "text", text: "appended" }],
      }),
    },
    {
      name: `${label}: text part inserted first`,
      document: withStep(document, at, index, {
        ...step,
        content: [{ type: "text", text: "inserted first" }, ...content],
      }),
    },
    {
      name: `${label}: action appended`,
      document: withStep(document, at, index, {
        ...step,
        content: [...content, { type: "action", action_id: added.action_id }],
        actions: [...actions, added],
      }),
    },
  ];
  const firstText = content.findIndex((part) => part.type === "text");
  if (firstText >= 0) {
    cases.push({
      name: `${label}: text part removed`,
      document: withStep(document, at, index, {
        ...step,
        content: content.filter((_part, i) => i !== firstText),
      }),
    });
  }

  const [firstAction] = actions;
  if (firstAction !== undefined && firstAction.error === undefined) {
    cases.push({
      name: `${label}: action ${firstAction.action_id} given a non-text result`,
      document: withStep(document, at, index, {
        ...step,
        actions: actions.map((action) =>
          action === firstAction
            ? { ...action, output: [{ type: "data", data: { a: 1 } }] }
            : action,
        ),
      }),
      refused: 'result part of type "data"',
    });
  }

  if (firstAction !== undefined) {
    cases.push({
      name: `${label}: marker removed, the action kept`,
      document: withStep(document, at, index, {
        ...step,
        content: content.filter(
          (part) => part.type !== "action" || part.action_id !== firstAction.action_id,
        ),
      }),
      refused: "has no part in the step's content",
    });
    cases.push({
      name: `${label}: action removed`,
      document: withStep(document, at, index, {
        ...step,
        content: content.filter(
          (part) => part.type !== "action" || part.action_id !== firstAction.action_id,
        ),
        actions: actions.filter((action) => action.action_id !== firstAction.action_id),
      }),
    });
  }

  return cases;
}

/** The root's title and start time also stand on the session record, which the reader derives from the same row. */
function trajectoryCases(document: SessionDocument): Case[] {
  const cases: Case[] = [];
  document.trajectory.trajectories.forEach((entry, at) => {
    const edit = (trajectory: TrajectoryWithSteps["trajectory"], name: string): void => {
      const trajectories = document.trajectory.trajectories.map((own, i) =>
        i === at ? { ...own, trajectory } : own,
      );
      const sessions = document.trajectory.sessions.map((session) => {
        if (session.session_id !== entry.trajectory_id) return session;

        const { title: _title, ...rest } = session.session;
        const kept = trajectory.title === undefined ? rest : { ...rest, title: trajectory.title };

        return { ...session, session: { ...kept, start_time: trajectory.start_time } };
      });
      cases.push({
        name: `${entry.trajectory_id}: ${name}`,
        document: {
          blobs: document.blobs,
          trajectory: { ...document.trajectory, sessions, trajectories },
        },
      });
    };
    if (entry.trajectory.title !== undefined) {
      edit({ ...entry.trajectory, title: `${entry.trajectory.title} edited` }, "title edited");
      const { title: _title, ...rest } = entry.trajectory;
      edit(rest, "title deleted");
    }

    edit({ ...entry.trajectory, start_time: "2025-01-15T09:59:00.000Z" }, "start_time edited");
    const model = entry.trajectory.agent.model;
    if (model !== undefined) {
      edit(
        {
          ...entry.trajectory,
          agent: { ...entry.trajectory.agent, model: { ...model, name: `${model.name} edited` } },
        },
        "model edited",
      );
    }
  });

  return cases;
}

async function roundTrip(document: SessionDocument): Promise<SessionDocument> {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-edit-"));
  try {
    const files = await write(document, PROFILE, { home, workspace: WORKSPACE });

    return await read(locate(home, files.sessionId));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

async function fixtureDocument(): Promise<SessionDocument> {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-edit-src-"));
  try {
    buildStore(home, fixture<SchemaFixture>("schema.json"), fixture<RowsFixture>("session.json"));

    return await read(locate(home));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** A document a user could hand to `to`: every optional field present, an assistant error, a failed and an unanswered call. */
function foreignDocument(): SessionDocument {
  const bytes = new Uint8Array(Buffer.from(PIXEL, "base64"));
  const digest = sha256Urn(bytes);
  const trajectory: AtifTrajectory = {
    meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" },
    sessions: [
      {
        type: "session",
        session_id: "ses_foreign0000000000000000001",
        session: { title: "foreign", start_time: "2026-02-01T08:00:00.000Z" },
      },
    ],
    trajectories: [
      {
        type: "trajectory",
        session_id: "ses_foreign0000000000000000001",
        trajectory_id: "ses_foreign0000000000000000001",
        trajectory: {
          title: "foreign",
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
            content: [
              { type: "text", text: "Look at this." },
              {
                type: "image",
                source: {
                  digest,
                  media_type: "image/png",
                  size_bytes: bytes.byteLength,
                  filename: "dot.png",
                },
              },
            ],
          },
          {
            source: "agent",
            agent_name: "build",
            start_time: "2026-02-01T08:00:01.000Z",
            model: { name: "example-model", provider: "anthropic" },
            content: [
              { type: "text", text: "Checking." },
              { type: "action", action_id: "call_a" },
              { type: "action", action_id: "call_b" },
              { type: "action", action_id: "call_c" },
              { type: "action", action_id: "call_d" },
            ],
            actions: [
              {
                action_id: "call_a",
                name: "shell",
                arguments: { command: "printf hi" },
                output: [{ type: "text", text: "hi" }],
                start_time: "2026-02-01T08:00:01.200Z",
                end_time: "2026-02-01T08:00:01.400Z",
              },
              {
                action_id: "call_b",
                name: "read",
                arguments: { path: "/home/example/project/missing.txt" },
                errored: true,
                error: { code: "tool.execution", message: "File not found" },
                start_time: "2026-02-01T08:00:01.500Z",
                end_time: "2026-02-01T08:00:01.600Z",
              },
              { action_id: "call_c", name: "glob", arguments: { pattern: "*" } },
              { action_id: "call_d", name: "grep", arguments: { pattern: "dot" } },
            ],
            metrics: {
              input_tokens: 700,
              output_tokens: 8,
              cache_read_tokens: 100,
              cache_write_tokens: 50,
              reasoning_tokens: 0,
              cost_usd: 0.01,
            },
            end_time: "2026-02-01T08:00:02.000Z",
            stop_reason: "tool-calls",
          },
          {
            source: "agent",
            agent_name: "build",
            start_time: "2026-02-01T08:00:03.000Z",
            model: { name: "example-model", provider: "anthropic" },
            content: [],
            actions: [],
            metrics: {
              input_tokens: 10,
              output_tokens: 0,
              cache_read_tokens: 0,
              cache_write_tokens: 0,
              reasoning_tokens: 0,
              cost_usd: 0,
            },
            end_time: "2026-02-01T08:00:03.500Z",
            stop_reason: "error",
            error: { code: "provider.transport", message: "connection reset" },
          },
          {
            source: "user",
            start_time: "2026-02-01T08:00:04.000Z",
            content: [{ type: "text", text: "Again." }],
          },
          {
            source: "system",
            start_time: "2026-02-01T08:00:04.100Z",
            compaction: { trigger: "auto" },
            metrics: {
              input_tokens: 400,
              output_tokens: 12,
              cache_read_tokens: 0,
              cache_write_tokens: 0,
              reasoning_tokens: 0,
              cost_usd: 0,
            },
            error: { code: "compaction.failed", message: "off template" },
          },
          {
            source: "system",
            start_time: "2026-02-01T08:00:04.200Z",
            compaction: { trigger: "auto", summary: "## Objective\n- Look at the dot." },
            metrics: {
              input_tokens: 410,
              output_tokens: 20,
              cache_read_tokens: 0,
              cache_write_tokens: 0,
              reasoning_tokens: 0,
              cost_usd: 0,
            },
          },
          {
            source: "agent",
            agent_name: "build",
            start_time: "2026-02-01T08:00:05.000Z",
            model: { name: "example-model", provider: "anthropic" },
            content: [{ type: "text", text: "A dot." }],
            actions: [],
            metrics: {
              input_tokens: 120,
              output_tokens: 3,
              cache_read_tokens: 0,
              cache_write_tokens: 0,
              reasoning_tokens: 0,
              cost_usd: 0,
            },
            end_time: "2026-02-01T08:00:05.500Z",
            stop_reason: "stop",
          },
        ],
      },
    ],
    extensions: [],
  };
  return { trajectory, blobs: new Map([[digest, bytes]]) };
}

function casesOf(source: SessionDocument): Case[] {
  return [
    ...trajectoryCases(source),
    ...source.trajectory.trajectories.flatMap((entry, at) =>
      entry.steps.flatMap((step, index) => [
        ...stepCases(source, at, index, step),
        ...structuralCases(source, at, index, step),
      ]),
    ),
  ];
}

const SOURCE = await fixtureDocument();
const FOREIGN = foreignDocument();
const FOREIGN_STORED = await roundTrip(FOREIGN);
const CASES: Case[] = [...casesOf(SOURCE), ...casesOf(FOREIGN_STORED)];

test(`the fixture yields a case list wide enough to mean something (${CASES.length} cases)`, () => {
  expect(CASES.length).toBeGreaterThan(100);
  expect(CASES.some((entry) => entry.name.endsWith("output deleted"))).toBe(true);
  expect(CASES.some((entry) => entry.name.endsWith("error.code edited"))).toBe(true);
  expect(CASES.some((entry) => entry.name.endsWith("stop_reason edited"))).toBe(true);
  expect(CASES.some((entry) => entry.name.endsWith("errored edited"))).toBe(true);
  expect(CASES.some((entry) => entry.name.includes("marker removed"))).toBe(true);
  expect(
    CASES.some(
      (entry) => entry.name.includes("ses_foreign") && entry.name.endsWith("error.code edited"),
    ),
  ).toBe(true);
  expect(CASES.some((entry) => entry.name.endsWith("moved earlier"))).toBe(true);
  expect(CASES.some((entry) => entry.name.endsWith("image deleted"))).toBe(true);
  expect(CASES.some((entry) => entry.name.endsWith("inserted first"))).toBe(true);
});

for (const entry of CASES) {
  test(`edit survives the store: ${entry.name}`, async () => {
    if (entry.refused !== undefined) {
      await expect(roundTrip(entry.document)).rejects.toThrow(entry.refused);
      return;
    }

    const back = await roundTrip(entry.document);
    const expected = entry.expected ?? entry.document.trajectory;
    expect(stripNamespace(back.trajectory)).toEqual(stripNamespace(expected));
    expect([...back.blobs.keys()].sort()).toEqual(referencedBlobs(entry.document));
  });
}

test("a foreign document with every optional field present reads back as itself plus the namespace", async () => {
  const document = FOREIGN;
  const back = FOREIGN_STORED;
  expect(stripNamespace(back.trajectory)).toEqual(document.trajectory);
  expect([...back.blobs.keys()]).toEqual([...document.blobs.keys()]);
});
