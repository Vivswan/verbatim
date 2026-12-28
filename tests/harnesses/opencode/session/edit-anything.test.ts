// Edit anything the reader exposes and the writer keeps it: for each step of the fixture sessions, every scalar
// mutated alone, every optional field deleted alone, a part and an action appended and removed; for each
// trajectory, its scalars edited and every optional field of the trajectory and of its agent deleted alone; each
// edited document is written to a fresh home, read back, and compared to the edit with verbatim's namespace
// stripped. A writer that let a recorded value win over an edit, invented a value for an absent one, or dropped a
// field shows up here as one named case; a foreign document with every optional field present proves the same
// with no record to fall back on. The step fields the store cannot leave absent (its start time, metrics, model,
// agent) and the ones the writer owns (a blob's digest and size) are not edited; a trajectory field the store
// cannot leave absent (the start, the agent's version, the environment) is deleted all the same, and the case
// expects the writer's own value back. The foreign document, once stored, is a second source, so its assistant
// error and its unanswered call get the same edits. Every ATIF field the store has no home for is set once, one of
// each kind, and must be refused by its path. Not covered here: the recorded project columns and rawFinish (under
// the namespace this comparison strips; write.test asserts them on the rows) and structural edits on system steps.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256Urn } from "../../../../src/atif/blobs.ts";
import type {
  Action,
  AtifTrajectory,
  ContentPart,
  Sha256Urn,
  Step,
  TrajectoryWithSteps,
} from "../../../../src/atif/records.ts";
import {
  HARNESS_NAME,
  PROVIDER_ID,
  SESSION_TITLE,
} from "../../../../src/harnesses/opencode/records.ts";
import { locate } from "../../../../src/harnesses/opencode/session/locate.ts";
import { read } from "../../../../src/harnesses/opencode/session/read.ts";
import { write } from "../../../../src/harnesses/opencode/session/write.ts";
import type { SessionDocument } from "../../../../src/harnesses/records.ts";
import type { Profile } from "../../../../src/profile/records.ts";
import {
  buildStore,
  fixture,
  type RowsFixture,
  type SchemaFixture,
  stripNamespace,
} from "./store.ts";

const WORKSPACE = "/home/example/project";
const PROFILE = fixture<Profile>("profile.json");
const STORE_OWNED = new Set(["type", "action_id", "source", "extensions", "digest", "size_bytes"]);
const STEP_OPTIONAL = ["end_time", "stop_reason", "error"] as const;
const ACTION_OPTIONAL = ["output", "start_time", "end_time", "error"] as const;
const TRAJECTORY_OPTIONAL = [
  "title",
  "start_time",
  "environments",
  "parent_trajectory_id",
] as const;
const AGENT_OPTIONAL = ["version", "model"] as const;
// The ATIF fields the store has no home for, one of each kind the writer refuses, each by its path; the value is
// what the field is set to, and an index past a list's end appends. A field the file writer derives is set to a
// value the steps do not derive.
interface Uncarried {
  readonly path: string;
  readonly value: unknown;
  /** The path the refusal names, when it lies under the one set. */
  readonly at?: string;
}

const UNCARRIED: readonly Uncarried[] = [
  { path: "meta.create_time", value: "2026-02-01T08:00:00.000Z" },
  {
    path: "extensions[0]",
    value: { type: "extension", extension: { namespace: "example.com", data: {} } },
  },
  { path: "trajectories[0].trajectory.status", value: "completed" },
  { path: "trajectories[0].trajectory.end_time", value: "2026-02-01T09:00:00.000Z" },
  { path: "trajectories[0].trajectory.final_metrics", value: { total_llm_calls: 1 } },
  { path: "trajectories[0].trajectory.ancestor_trajectory_ids", value: ["elsewhere"] },
  { path: "trajectories[0].trajectory.trajectory_depth", value: 7 },
  { path: "trajectories[0].trajectory.step_count", value: 99 },
  { path: "trajectories[0].trajectory.tags", value: ["x"] },
  { path: "trajectories[0].trajectory.notes", value: "n" },
  { path: "trajectories[0].trajectory.version", value: "1" },
  { path: "trajectories[0].trajectory.principal", value: { identifier: "u" } },
  { path: "trajectories[0].trajectory.error", value: { message: "m" } },
  { path: "trajectories[0].trajectory.first_step_id", value: 2 },
  { path: "trajectories[0].trajectory.modified_fields", value: {} },
  { path: "trajectories[0].trajectory.agent.name", value: "verbatim-probe" },
  { path: "trajectories[0].trajectory.agent.version", value: "9.9.9" },
  { path: "trajectories[0].trajectory.agent.role", value: "r" },
  { path: "trajectories[0].trajectory.agent.identifier", value: "i" },
  { path: "trajectories[0].trajectory.agent.system_instructions", value: "s" },
  { path: "trajectories[0].trajectory.agent.skills", value: [] },
  { path: "trajectories[0].trajectory.agent.mcp_servers", value: [] },
  { path: "trajectories[0].trajectory.agent.subagents", value: [] },
  { path: "trajectories[0].trajectory.agent.tools", value: [] },
  { path: "trajectories[0].trajectory.agent.model.version", value: "v" },
  { path: "trajectories[0].trajectory.agent.model.extensions", value: { "example.com": {} } },
  { path: "trajectories[0].trajectory.extensions", value: { "example.com": {} } },
  { path: "trajectories[0].trajectory.environments[0].os", value: "linux" },
  { path: "trajectories[0].trajectory.environments[1]", value: { cwd: "/elsewhere" } },
  { path: "trajectories[0].session_id", value: "ses_other" },
  { path: "sessions[0].session_id", value: "ses_other" },
  { path: "sessions[0].session.title", value: "another title" },
  { path: "sessions[0].session.end_time", value: "2026-02-01T09:00:00.000Z" },
  { path: "sessions[0].session.tags", value: ["x"] },
  { path: "sessions[0].session.principal", value: { identifier: "u" } },
  { path: "trajectories[0].steps[0].agent_name", value: "build" },
  { path: "trajectories[0].steps[0].stop_reason", value: "stop" },
  { path: "trajectories[0].steps[0].metrics", value: { input_tokens: 1 } },
  {
    path: "trajectories[0].steps[0].content[1]",
    value: { type: "data", data: {} },
    at: "trajectories[0].steps[0].content[1].type",
  },
  {
    path: "trajectories[0].steps[0].content[1]",
    value: { type: "audio", source: { media_type: "audio/wav" } },
    at: "trajectories[0].steps[0].content[1].type",
  },
  {
    path: "trajectories[0].steps[0].content[1]",
    value: { type: "video", source: { media_type: "video/mp4" } },
    at: "trajectories[0].steps[0].content[1].type",
  },
  {
    path: "trajectories[0].steps[0].content[1]",
    value: { type: "document", source: { media_type: "application/pdf" } },
    at: "trajectories[0].steps[0].content[1].type",
  },
  { path: "trajectories[0].steps[0].extensions", value: { "example.com": {} } },
  { path: "sessions[0].session.extensions", value: { "example.com": {} } },
  { path: "trajectories[0].trajectory.agent.extensions", value: { "example.com": {} } },
  { path: "trajectories[0].trajectory.environments[0].extensions", value: { "example.com": {} } },
  { path: "trajectories[0].steps[1].event_ids", value: ["e"] },
  { path: "trajectories[0].steps[1].citations", value: [] },
  { path: "trajectories[0].steps[1].original_trajectory_id", value: "t" },
  { path: "trajectories[0].steps[1].modified_fields", value: {} },
  { path: "trajectories[0].steps[1].metrics.duration_ms", value: 1 },
  { path: "trajectories[0].steps[1].model.version", value: "v" },
  { path: "trajectories[0].steps[1].content[0].modified_fields", value: {} },
  {
    path: "trajectories[0].steps[1].content[2]",
    value: { type: "reasoning", reasoning: { text: "r" } },
    at: "trajectories[0].steps[1].content[2].type",
  },
  {
    path: "trajectories[0].steps[1].content[2]",
    value: { type: "image", source: { media_type: "image/png" } },
    at: "trajectories[0].steps[1].content[2].type",
  },
  {
    path: "trajectories[0].steps[1].content[2]",
    value: { type: "data", data: { type: "text", text: "x" } },
    at: "trajectories[0].steps[1].content[2].data.type",
  },
  {
    path: "trajectories[0].steps[1].content[2]",
    value: { type: "data", data: { type: "tool", tool: "shell" } },
    at: "trajectories[0].steps[1].content[2].data.type",
  },
  {
    path: "trajectories[0].steps[1].content[2]",
    value: { type: "data", data: {} },
    at: "trajectories[0].steps[1].content[2].data.type",
  },
  { path: "trajectories[0].steps[1].content[0].extensions", value: { "example.com": {} } },
  { path: "trajectories[0].steps[1].content[1].extensions", value: { "example.com": {} } },
  { path: "trajectories[0].steps[1].actions[0].extensions", value: { "example.com": {} } },
  { path: "trajectories[0].steps[1].actions[0].error.extensions", value: { "example.com": {} } },
  { path: "trajectories[0].steps[1].actions[0].errored", value: false },
  {
    path: "trajectories[0].steps[1].actions[0].canonical",
    value: { type: "file_read", file_read: {} },
  },
  { path: "trajectories[0].steps[1].actions[0].type", value: "tool" },
  { path: "trajectories[0].steps[1].actions[0].executor", value: "client" },
  {
    path: "trajectories[0].steps[1].actions[0].approval",
    value: { decision: "approved", authority: "user" },
  },
  { path: "trajectories[0].steps[1].actions[0].model", value: { name: "m" } },
  { path: "trajectories[0].steps[1].actions[0].metrics", value: {} },
  { path: "trajectories[0].steps[1].actions[0].task_id", value: "t" },
  { path: "trajectories[0].steps[1].actions[0].modified_fields", value: {} },
  {
    path: "trajectories[0].steps[1].actions[0].output[0].extensions",
    value: { "example.com": {} },
  },
  { path: "trajectories[0].steps[1].metrics.extensions", value: { "example.com": {} } },
];
// The same for a child trajectory, which the fixture has and the foreign document does not.
const UNCARRIED_CHILD: readonly Uncarried[] = [
  { path: "trajectories[1].trajectory.parent_reason", value: "subagent" },
  { path: "trajectories[1].trajectory.parent_action_id", value: "call_x" },
  { path: "trajectories[1].trajectory.parent_step_id", value: 99 },
];
// The same on a completed compaction step, whose index differs between the two sources.
const UNCARRIED_COMPACTION: readonly { readonly key: string; readonly value: unknown }[] = [
  { key: "compaction.boundary", value: "replace" },
  { key: "compaction.tokens_before", value: 700 },
  { key: "content", value: [{ type: "text", text: "Context compacted." }] },
  { key: "agent_name", value: "build" },
  { key: "end_time", value: "2026-02-01T09:00:00.000Z" },
  { key: "compaction.extensions", value: { "example.com": {} } },
  { key: "extensions", value: { "example.com": {} } },
];
const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC";

type Path = readonly (string | number)[];
type TrajectoryRecord = TrajectoryWithSteps["trajectory"];

/** One edited document and what the round trip must give back: the edit itself, a transform of it, or a refusal. */
interface Case {
  readonly name: string;
  readonly document: SessionDocument;
  readonly expected?: AtifTrajectory;
  readonly refused?: string;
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

function withoutKey(root: unknown, path: Path): unknown {
  const parent = path.slice(0, -1);
  const key = path[path.length - 1];

  return setPath(root, parent, (value) => {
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

/** A path as the writer prints one: dotted keys with `[n]` indexes. */
function printPath(path: Path): string {
  let text = "";
  for (const segment of path) {
    if (typeof segment === "number") text += `[${segment}]`;
    else text += text === "" ? segment : `.${segment}`;
  }

  return text;
}

/** The words the writer refuses an edited scalar by: the flag's own path for errored, the step's path and the word for a value the store lacks. */
function scalarRefusal(at: number, index: number, path: Path): string | undefined {
  const key = String(path.at(-1));
  const step = `${HARNESS_NAME} refuses trajectories[${at}].steps[${index}]`;
  if (key === "errored") return `${step}.${printPath(path)}`;
  if (key === "stop_reason") return `${step}.stop_reason: stop reason`;
  if (key === "trigger") return `${step}.compaction.trigger: compaction trigger`;

  return undefined;
}

/** A dotted path with `[n]` indexes, as the writer prints one, as the keys to walk. */
function pathOf(text: string): Path {
  return text.split(".").flatMap((segment) => {
    const match = /^([^[]+)((?:\[\d+\])*)$/.exec(segment);
    if (match === null) throw new Error(`not a path segment: ${segment}`);

    const indexes = [...(match[2] ?? "").matchAll(/\[(\d+)\]/g)].map((found) => Number(found[1]));

    return [match[1] ?? "", ...indexes];
  });
}

/** `root` with the value at `path` replaced by `edit` of it; a missing key or an index at a list's end is added. */
function setPath(root: unknown, path: Path, edit: (value: unknown) => unknown): unknown {
  const [head, ...rest] = path;
  if (head === undefined) return edit(root);
  if (Array.isArray(root)) {
    const list = head === root.length ? [...root, undefined] : root;

    return list.map((item, index) => (index === head ? setPath(item, rest, edit) : item));
  }

  const record = (root ?? {}) as Record<string, unknown>;

  return { ...record, [head]: setPath(record[head], rest, edit) };
}

/** Every field the store has no home for, set on the document and refused by that path. */
function uncarriedCases(document: SessionDocument): Case[] {
  const entries = [...UNCARRIED];
  if (document.trajectory.trajectories.length > 1) entries.push(...UNCARRIED_CHILD);
  const [root] = document.trajectory.trajectories;
  const compaction = root?.steps.findIndex((step) => step.compaction?.summary !== undefined) ?? -1;
  if (compaction >= 0) {
    for (const { key, value } of UNCARRIED_COMPACTION) {
      entries.push({ path: `trajectories[0].steps[${compaction}].${key}`, value });
    }
  }

  const imageStep =
    root?.steps.findIndex((step) => (step.content ?? []).some((part) => part.type === "image")) ??
    -1;
  const image = root?.steps[imageStep]?.content?.findIndex((part) => part.type === "image") ?? -1;
  if (imageStep >= 0 && image >= 0) {
    const source = `trajectories[0].steps[${imageStep}].content[${image}].source`;
    entries.push({ path: `${source}.size_bytes`, value: 999 });
    entries.push({ path: `${source}.digest`, value: `urn:sha256:${"0".repeat(64)}` });
  }

  return entries.map(({ path, value, at }) => ({
    name: `${root?.trajectory_id ?? "document"}: ${path} set`,
    document: {
      blobs: document.blobs,
      trajectory: setPath(document.trajectory, pathOf(path), () => value) as AtifTrajectory,
    },
    refused: `${HARNESS_NAME} refuses ${at ?? path}`,
  }));
}

function stepCases(document: SessionDocument, at: number, index: number, step: Step): Case[] {
  const label = `${document.trajectory.trajectories[at]?.trajectory_id ?? at} step ${index + 1}`;
  const cases: Case[] = [];
  for (const path of scalarPaths(step, [])) {
    const edited = setPath(step, path, mutated) as Step;
    const refused = scalarRefusal(at, index, path);
    cases.push({
      name: `${label}: ${path.join(".")} edited`,
      document: withStep(document, at, index, edited),
      ...(refused === undefined ? {} : { refused }),
    });
    if (isTimestamp(valueAt(step, path))) {
      const earlier = setPath(step, path, (value) => mutated(value, -1000)) as Step;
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
          refused: `${HARNESS_NAME} refuses trajectories[${at}].steps[${index}].actions[${position}].errored: the action is marked errored without error details`,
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
  const digests = document.trajectory.trajectories
    .flatMap((entry) => entry.steps)
    .flatMap((step) => step.content ?? [])
    .flatMap((part) =>
      part.type === "image" && part.source.digest !== undefined ? [part.source.digest] : [],
    );

  return [...new Set(digests)].sort();
}

/**
 * A user message is one text, then its attachments. Every user step gets every arrangement, from the hand-authored
 * pixel where it has no image: an image appended survives; a second text, an attachment before the text, no text,
 * and no content are refused by the part's path.
 */
function userCases(document: SessionDocument, at: number, index: number, step: Step): Case[] {
  const label = `${document.trajectory.trajectories[at]?.trajectory_id ?? at} step ${index + 1}`;
  const where = `${HARNESS_NAME} refuses trajectories[${at}].steps[${index}].content`;
  const content = step.content ?? [];
  const bytes = new Uint8Array(Buffer.from(PIXEL, "base64"));
  const digest = sha256Urn(bytes);
  const pixel: ContentPart = {
    type: "image",
    source: { digest, media_type: "image/png", size_bytes: bytes.byteLength, filename: "dot.png" },
  };
  const blobs = new Map([...document.blobs, [digest, bytes]]);
  const arranged = (name: string, parts: readonly ContentPart[], refused?: string): Case => ({
    name: `${label}: ${name}`,
    document: { ...withStep(document, at, index, { ...step, content: parts }), blobs },
    ...(refused === undefined ? {} : { refused }),
  });
  const texts = content.filter((part) => part.type === "text");
  const images = content.filter((part) => part.type === "image");
  const withImage = images.length > 0 ? content : [...content, pixel];
  const cases = [
    arranged(
      "second text appended",
      [...content, { type: "text", text: "after" }],
      `${where}[${content.length}]`,
    ),
    arranged("image before the text", [...withImage].reverse(), `${where}[0]`),
    arranged(
      "text deleted, the image kept",
      withImage.filter((part) => part.type !== "text"),
      `${where}[0]`,
    ),
    arranged("content emptied", [], `${where}[0]`),
  ];
  cases.push(
    images.length > 0 ? arranged("image deleted", texts) : arranged("image appended", withImage),
  );

  return cases;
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
      refused: `${HARNESS_NAME} refuses trajectories[${at}].steps[${index}].actions[0].output[0].type`,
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
      refused: `${HARNESS_NAME} refuses trajectories[${at}].steps[${index}].actions[0]: it has no part in the step's content`,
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

/** The document with one trajectory record replaced; the root's title and start time also stand on the session record, which the reader derives from the same row. */
function withTrajectory(
  document: SessionDocument,
  at: number,
  trajectory: TrajectoryRecord,
): AtifTrajectory {
  const entry = document.trajectory.trajectories[at];
  const trajectories = document.trajectory.trajectories.map((own, i) =>
    i === at ? { ...own, trajectory } : own,
  );
  const sessions = document.trajectory.sessions.map((session) => {
    if (session.session_id !== entry?.trajectory_id) return session;

    const { title: _title, start_time: _start, ...rest } = session.session;
    const title = trajectory.title === undefined ? {} : { title: trajectory.title };
    const start = trajectory.start_time === undefined ? {} : { start_time: trajectory.start_time };

    return { ...session, session: { ...rest, ...title, ...start } };
  });

  return { ...document.trajectory, sessions, trajectories };
}

/** One field deleted alone: the record as edited, the record the round trip hands back, or the words it is refused by. */
interface Deleted {
  readonly edited: TrajectoryRecord;
  readonly back: TrajectoryRecord;
  readonly refused?: string;
}

/**
 * A trajectory field deleted alone. The store cannot leave the title, the start, or the environment empty, so
 * the writer's own value comes back (the session title, the first step's time, the target workspace); a dropped
 * parent link leaves the document with two roots, which the writer refuses.
 */
function trajectoryDeleted(
  entry: TrajectoryWithSteps,
  key: (typeof TRAJECTORY_OPTIONAL)[number],
): Deleted {
  const { [key]: _dropped, ...edited } = entry.trajectory;
  const firstStart = entry.steps[0]?.start_time;
  switch (key) {
    case "title":
      return { edited, back: { ...edited, title: SESSION_TITLE } };
    case "start_time":
      return {
        edited,
        back: firstStart === undefined ? edited : { ...edited, start_time: firstStart },
      };
    case "environments":
      return { edited, back: { ...edited, environments: [{ cwd: WORKSPACE }] } };
    case "parent_trajectory_id":
      return {
        edited,
        back: edited,
        refused: `${HARNESS_NAME} refuses trajectories: an OpenCode session is one root trajectory`,
      };
  }
}

/** An agent field deleted alone: the model column is left empty, the version is the profile's whatever the document says. */
function agentDeleted(entry: TrajectoryWithSteps, key: (typeof AGENT_OPTIONAL)[number]): Deleted {
  const { [key]: _dropped, ...agent } = entry.trajectory.agent;
  const edited = { ...entry.trajectory, agent };
  switch (key) {
    case "version":
      return { edited, back: { ...edited, agent: { ...agent, version: PROFILE.harness.version } } };
    case "model":
      return { edited, back: edited };
  }
}

function trajectoryCases(document: SessionDocument): Case[] {
  const cases: Case[] = [];
  document.trajectory.trajectories.forEach((entry, at) => {
    const { trajectory } = entry;
    const label = entry.trajectory_id;
    const edit = (edited: TrajectoryRecord, name: string): void => {
      cases.push({
        name: `${label}: ${name}`,
        document: { blobs: document.blobs, trajectory: withTrajectory(document, at, edited) },
      });
    };
    if (trajectory.title !== undefined) {
      edit({ ...trajectory, title: `${trajectory.title} edited` }, "title edited");
    }

    edit({ ...trajectory, start_time: "2025-01-15T09:59:00.000Z" }, "start_time edited");
    const model = trajectory.agent.model;
    if (model !== undefined) {
      edit(
        {
          ...trajectory,
          agent: { ...trajectory.agent, model: { ...model, name: `${model.name} edited` } },
        },
        "model edited",
      );
    }

    const deletions: [string, Deleted][] = [
      ...TRAJECTORY_OPTIONAL.filter((key) => key in trajectory).map((key): [string, Deleted] => [
        `${key} deleted`,
        trajectoryDeleted(entry, key),
      ]),
      ...AGENT_OPTIONAL.filter((key) => key in trajectory.agent).map((key): [string, Deleted] => [
        `agent.${key} deleted`,
        agentDeleted(entry, key),
      ]),
    ];
    for (const [name, { edited, back, refused }] of deletions) {
      cases.push({
        name: `${label}: ${name}`,
        document: { blobs: document.blobs, trajectory: withTrajectory(document, at, edited) },
        ...(refused === undefined ? { expected: withTrajectory(document, at, back) } : { refused }),
      });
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

/** A document a user could hand to `to`: every optional field present, an agent provider unlike the plug-in's, an assistant error, a failed and an unanswered call. */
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
            model: { name: "example-model", provider: "other-provider" },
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

/**
 * A step model's provider deleted alone comes back as the agent's provider, and with the agent's model deleted too
 * as the plug-in's own, since every stored message names a provider.
 */
function providerCases(document: SessionDocument): Case[] {
  const cases: Case[] = [];
  document.trajectory.trajectories.forEach((entry, at) => {
    const index = entry.steps.findIndex((step) => step.model?.provider !== undefined);
    const step = entry.steps[index];
    if (step?.model === undefined) return;

    const { provider: _provider, ...model } = step.model;
    const agentProvider = entry.trajectory.agent.model?.provider;
    const label = `${entry.trajectory_id} step ${index + 1}`;
    cases.push({
      name: `${label}: model.provider deleted`,
      document: withStep(document, at, index, { ...step, model }),
      expected: withStep(document, at, index, {
        ...step,
        model: { ...model, provider: agentProvider ?? PROVIDER_ID },
      }).trajectory,
    });

    const agentModel = entry.trajectory.agent.model;
    if (agentModel?.provider !== undefined) {
      const { provider: _agentProvider, ...agentModelKept } = agentModel;
      const edited = {
        ...entry.trajectory,
        agent: { ...entry.trajectory.agent, model: agentModelKept },
      };
      const back = {
        ...entry.trajectory,
        agent: { ...entry.trajectory.agent, model: { ...agentModelKept, provider: PROVIDER_ID } },
      };
      cases.push({
        name: `${entry.trajectory_id}: agent.model.provider deleted`,
        document: { blobs: document.blobs, trajectory: withTrajectory(document, at, edited) },
        expected: withTrajectory(document, at, back),
      });
    }

    const { model: _agentModel, ...agent } = entry.trajectory.agent;
    const agentless = withStep(document, at, index, { ...step, model });
    cases.push({
      name: `${label}: model.provider deleted, agent.model deleted`,
      document: {
        blobs: document.blobs,
        trajectory: withTrajectory(agentless, at, { ...entry.trajectory, agent }),
      },
      expected: withTrajectory(
        withStep(document, at, index, { ...step, model: { ...model, provider: PROVIDER_ID } }),
        at,
        { ...entry.trajectory, agent },
      ),
    });
  });

  return cases;
}

function casesOf(source: SessionDocument): Case[] {
  return [
    ...trajectoryCases(source),
    ...providerCases(source),
    ...uncarriedCases(source),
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

// The classes that exist only while the fixtures hold their source: a failed call on the foreign document, a
// marker removed from its action, a result deleted, and a timestamp moved earlier.
test("the fixtures still yield the source-dependent classes", () => {
  const names = CASES.map((entry) => entry.name);
  expect(
    names.some((name) => name.includes("ses_foreign") && name.endsWith("error.code edited")),
  ).toBe(true);
  expect(names.some((name) => name.includes("marker removed"))).toBe(true);
  expect(names.some((name) => name.endsWith("output deleted"))).toBe(true);
  expect(names.some((name) => name.endsWith("moved earlier"))).toBe(true);
});

// Each case writes through the production writer, durable fsyncs included, so a loaded machine gets a wider
// allowance than bun's default before a case counts as hung.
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
  }, 30_000);
}

test("a foreign document with every optional field present reads back as itself plus the namespace", async () => {
  const document = FOREIGN;
  const back = FOREIGN_STORED;
  expect(stripNamespace(back.trajectory)).toEqual(document.trajectory);
  expect([...back.blobs.keys()]).toEqual([...document.blobs.keys()]);
});
