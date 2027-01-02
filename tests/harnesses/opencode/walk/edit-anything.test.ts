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
// each kind, and must be refused by its path in the typed refusal; a field the ATIF layer owns or derives is set
// too and must pass, read back as the layer or the store has it. Not covered here: the recorded project columns
// and rawFinish (under the namespace this comparison strips; round-trip.test.ts asserts them on the rows) and structural
// edits on system steps.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deleteInUnsafe, getInUnsafe, setInUnsafe, updateInUnsafe } from "@thi.ng/paths";
import { omit, pick } from "es-toolkit";
import { sha256Urn } from "../../../../src/atif/document/blobs.ts";
import { markedStep, UnwritableDocumentError } from "../../../../src/atif/document/model.ts";
import {
  type Action,
  type AtifTrajectory,
  type ContentPart,
  type MediaPart,
  type Sha256Urn,
  type Step,
  type Trajectory,
  type TrajectoryWithSteps,
  VERBATIM_EXTENSION_NAMESPACE,
  verbatimExtension,
} from "../../../../src/atif/document/records.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import {
  SESSION_DERIVED,
  UnsupportedFieldsError,
} from "../../../../src/harnesses/contract/walk/walk.ts";
import { OWN_PROVIDER } from "../../../../src/harnesses/opencode/harness/provider.ts";
import {
  HARNESS_NAME,
  isAttachment,
  SESSION_TITLE,
} from "../../../../src/harnesses/opencode/harness/records.ts";
import { write } from "../../../../src/harnesses/opencode/session/write.ts";
import { unsupportedFields, walk } from "../../../../src/harnesses/opencode/walk/walk.ts";
import {
  fieldKeys,
  fieldPath,
  isJsonObject,
  type JsonObject,
} from "../../../../src/shared/json.ts";
import { derivedOf } from "../../../helpers/contract/derived.ts";
import { expectOnePass } from "../../../helpers/contract/one-pass.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { planted, withoutNamespace } from "../../census/record-contract.ts";
import { foreignDocument, PIXEL, WORKSPACE } from "../harness/foreign.ts";
import { fixtureDocument, PROFILE, readStore } from "../harness/store.ts";

// Each case writes through the production writer, durable fsyncs included, so the file runs under the store cap.
setDefaultTimeout(STORE_CAP);

const STORE_OWNED = new Set(["type", "action_id", "source", "extensions", "digest", "size_bytes"]);
// The session columns the store binds to nothing, named here apart from the writer's own list so a column
// dropped from that list shows as a loss: every session_v2 column but the header's (id, parent, directory,
// title, version, model, creation) and the usage and update columns the writer moves.
const SESSION_UNBOUND = [
  "slug",
  "workspace_id",
  "fork_session_id",
  "fork_boundary",
  "path",
  "share_url",
  "summary_additions",
  "summary_deletions",
  "summary_files",
  "summary_diffs",
  "metadata",
  "revert",
  "permission",
  "agent",
  "time_busy",
  "time_idle",
  "time_viewed",
  "idle_outcome",
  "time_compacting",
  "time_archived",
  "time_suspended",
  "resume_attempts",
  "doorbell",
] as const;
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
  /** The paths the refusal names, stated outright, where they are neither the path set nor its namespaces. */
  readonly refused?: readonly string[];
}

const UNCARRIED: readonly Uncarried[] = [
  { path: "meta.extensions", value: { "example.com": {} } },
  {
    path: "extensions[0]",
    value: { type: "extension", extension: { namespace: "example.com", data: {} } },
  },
  { path: "trajectories[0].trajectory.step_count", value: 99 },
  { path: "trajectories[0].trajectory.tags", value: ["x"] },
  { path: "trajectories[0].trajectory.notes", value: "n" },
  { path: "trajectories[0].trajectory.version", value: "1" },
  { path: "trajectories[0].trajectory.principal", value: { identifier: "u" } },
  { path: "trajectories[0].trajectory.error", value: { message: "m" } },
  { path: "trajectories[0].trajectory.modified_fields", value: {} },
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
  { path: "trajectories[0].steps[0].agent_name", value: "build" },
  { path: "trajectories[0].steps[0].stop_reason", value: "completed" },
  { path: "trajectories[0].steps[0].metrics", value: { input_tokens: 1 } },
  { path: "trajectories[0].steps[0].content[1]", value: { type: "data", data: {} } },
  { path: "trajectories[0].steps[0].extensions", value: { "example.com": {} } },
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
  },
  {
    path: "trajectories[0].steps[1].content[2]",
    value: { type: "image", source: { media_type: "image/png" } },
  },
  {
    path: "trajectories[0].steps[1].content[2]",
    value: { type: "data", data: { type: "text", text: "x" } },
  },
  {
    path: "trajectories[0].steps[1].content[2]",
    value: { type: "data", data: { type: "tool", tool: "shell" } },
  },
  { path: "trajectories[0].steps[1].content[2]", value: { type: "data", data: {} } },
  { path: "trajectories[0].steps[1].content[0].extensions", value: { "example.com": {} } },
  { path: "trajectories[0].steps[1].content[1].extensions", value: { "example.com": {} } },
  { path: "trajectories[0].steps[1].actions[0].extensions", value: { "example.com": {} } },
  // An error with a namespace of another's: the map goes whole, its one namespace refused, and the flag the store
  // gives back beside an error is its own.
  {
    path: "trajectories[0].steps[1].actions[0].error",
    value: { code: "tool.execution", message: "boom", extensions: { "example.com": {} } },
    refused: ["steps[1].actions[0].error.extensions"],
  },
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
// The fields the ATIF layer owns (its header derivations, which it fills again on the next file) and the agent's
// identity (the harness's own on read back), each set and written: what comes back is the layer's or the store's.
interface Owned {
  readonly path: string;
  readonly value: unknown;
  /** What the read-back holds there; absent means the reader gives none. */
  readonly back?: unknown;
}

// The version a round trip gives back as the agent's: the trajectory mark's, which the fixture's rows carry and a
// store write of the foreign document stamped, else the profile's, for a trajectory an edit left without the mark.
function writtenVersion(trajectory: Trajectory | undefined): string {
  const marked =
    trajectory === undefined
      ? undefined
      : verbatimExtension("trajectory", trajectory)?.harness?.version;

  return typeof marked === "string" ? marked : PROFILE.harness.version;
}

const OWNED: readonly Owned[] = [
  { path: "meta.create_time", value: "2026-02-01T08:00:00.000Z" },
  { path: "trajectories[0].trajectory.end_time", value: "2026-02-01T09:00:00.000Z" },
  { path: "trajectories[0].trajectory.ancestor_trajectory_ids", value: ["elsewhere"] },
  { path: "trajectories[0].trajectory.trajectory_depth", value: 7 },
  { path: "trajectories[0].trajectory.first_step_id", value: 2 },
  { path: "trajectories[0].trajectory.agent.name", value: "verbatim-probe", back: HARNESS_NAME },
];

type Path = readonly (string | number)[];
type TrajectoryRecord = TrajectoryWithSteps["trajectory"];

/**
 * One edited document and what the round trip must give back: the edit itself, a transform of it, the paths of the
 * typed refusal, or the path the writer refuses the whole document by; `unwritable` beside `refused` is the document
 * less the refused paths refused whole, which the write's fixed-point admit reaches outright.
 */
interface Case {
  readonly name: string;
  readonly document: SessionDocument;
  readonly expected?: AtifTrajectory;
  readonly refused?: readonly string[];
  readonly unwritable?: string;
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

function withStep(
  document: SessionDocument,
  at: number,
  index: number,
  step: Step,
): SessionDocument {
  return planted(document, ["trajectories", at, "steps", index], step);
}

/** The record's prefix in the writer's grammar: the root bare, a child under `trajectories[k]`. */
function prefix(at: number): string {
  return at === 0 ? "" : `trajectories[${at}].`;
}

/** A set path in this file's spelling as the writer names it: the header's fields bare under the record. */
function grammarOf(setPath: string): string {
  const keys = fieldKeys(setPath);
  const [first, second, third] = keys;
  if (first !== "trajectories" || typeof second !== "number") return fieldPath(...keys);

  const rest = third === "trajectory" ? keys.slice(3) : keys.slice(2);

  return fieldPath(...(second === 0 ? rest : ["trajectories", second, ...rest]));
}

/**
 * The path the writer refuses an edited scalar by: the flag's own for errored, the field's for a value the store
 * lacks; a trigger that is the compaction's only key empties it, and a system step without one has no row, so
 * the step goes whole.
 */
function scalarRefusal(at: number, index: number, path: Path, step: Step): string[] | undefined {
  const key = String(path.at(-1));
  const owner = `${prefix(at)}steps[${index}]`;
  if (key === "errored") return [`${owner}.${fieldPath(...path)}`];
  if (key === "stop_reason") return [`${owner}.stop_reason`];
  if (key === "trigger") {
    return Object.keys(step.compaction ?? {}).length === 1
      ? [owner]
      : [`${owner}.compaction.trigger`];
  }

  return undefined;
}

/**
 * The paths a set field is refused by: as stated; each namespace of the document's own extensions map; else the
 * field, or the part, itself (a map set under a trajectory loses every namespace, so it goes whole).
 */
function refusedBy({ path, value, at, refused }: Uncarried): string[] {
  if (refused !== undefined) return [...refused];

  const base = grammarOf(at ?? path);
  if (path.endsWith("extensions") && !path.startsWith("trajectories")) {
    return Object.keys(value as object).map((namespace) => `${base}[${JSON.stringify(namespace)}]`);
  }

  return [base];
}

/** Every field the ATIF layer owns or derives, set and written: read back as the layer or the store has it. */
function ownedCases(document: SessionDocument): Case[] {
  const [root] = document.trajectory.trajectories;
  const derived = derivedOf(document.trajectory, root?.trajectory_id ?? "");
  const entries: Owned[] = [
    ...OWNED,
    {
      path: "trajectories[0].trajectory.agent.version",
      value: "9.9.9",
      back: writtenVersion(root?.trajectory),
    },
    { path: "trajectories[0].trajectory.status", value: derived.status },
    { path: "trajectories[0].trajectory.final_metrics", value: derived.final_metrics },
  ];

  return entries.map(({ path, value, back }) => {
    const keys = fieldKeys(path);
    const edited = updateInUnsafe(document.trajectory, keys, () => value) as AtifTrajectory;
    const expected = (
      back === undefined ? deleteInUnsafe(edited, keys) : updateInUnsafe(edited, keys, () => back)
    ) as AtifTrajectory;

    return {
      name: `${root?.trajectory_id ?? "document"}: ${path} set, the layer's or the store's`,
      document: { blobs: document.blobs, trajectory: edited },
      expected,
    };
  });
}

/** Every field the store has no home for, set on the document and refused by that path. */
function uncarriedCases(document: SessionDocument): Case[] {
  const [root] = document.trajectory.trajectories;
  const derived = derivedOf(document.trajectory, root?.trajectory_id ?? "");
  const entries: Uncarried[] = [
    ...UNCARRIED,
    {
      path: "trajectories[0].trajectory.status",
      value: derived.status === "cancelled" ? "running" : "cancelled",
    },
    { path: "trajectories[0].trajectory.final_metrics", value: { total_llm_calls: 999 } },
  ];
  if (document.trajectory.trajectories.length > 1) entries.push(...UNCARRIED_CHILD);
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
  }

  // A part set on an agent step is appended, so no marker of the step is displaced.
  const appended = (entry: Uncarried): Uncarried => {
    const match = /^trajectories\[0\]\.steps\[(\d+)\]\.content\[\d+\]$/.exec(entry.path);
    const step = match === null ? undefined : root?.steps[Number(match[1])];
    if (step === undefined || step.source !== "agent") return entry;

    const end = step.content?.length ?? 0;

    return { ...entry, path: `trajectories[0].steps[${match?.[1]}].content[${end}]` };
  };

  return entries.map(appended).map((entry) => ({
    name: `${root?.trajectory_id ?? "document"}: ${entry.path} set`,
    document: {
      blobs: document.blobs,
      trajectory: updateInUnsafe(
        document.trajectory,
        fieldKeys(entry.path),
        () => entry.value,
      ) as AtifTrajectory,
    },
    refused: refusedBy(entry),
  }));
}

function stepCases(document: SessionDocument, at: number, index: number, step: Step): Case[] {
  const label = `${document.trajectory.trajectories[at]?.trajectory_id ?? at} step ${index + 1}`;
  const cases: Case[] = [];
  for (const path of scalarPaths(step, [])) {
    const edited = updateInUnsafe(step, path, mutated) as Step;
    const refused = scalarRefusal(at, index, path, step);
    cases.push({
      name: `${label}: ${path.join(".")} edited`,
      document: withStep(document, at, index, edited),
      ...(refused === undefined ? {} : { refused }),
    });
    if (isTimestamp(getInUnsafe(step, path))) {
      const earlier = updateInUnsafe(step, path, (value: unknown) => mutated(value, -1000)) as Step;
      cases.push({
        name: `${label}: ${path.join(".")} moved earlier`,
        document: withStep(document, at, index, earlier),
      });
    }
  }

  cases.push(...deletionCases(document, at, index, step, label));
  (step.actions ?? []).forEach((action, position) => {
    cases.push(...actionCases(document, at, index, step, action, position));
  });

  return cases;
}

// Each optional field of the step deleted alone. A compaction row holds a summary, or an error when it failed:
// a compaction left with neither goes whole.
function deletionCases(
  document: SessionDocument,
  at: number,
  index: number,
  step: Step,
  label: string,
): Case[] {
  const cases: Case[] = [];
  const own = `${prefix(at)}steps[${index}]`;
  const bare = step.source === "system" && step.compaction?.summary === undefined;
  for (const key of STEP_OPTIONAL) {
    if (!(key in step)) continue;

    cases.push({
      name: `${label}: ${key} deleted`,
      document: withStep(document, at, index, deleteInUnsafe(step, [key]) as Step),
      ...(key === "error" && bare ? { refused: [own] } : {}),
    });
  }

  if (step.compaction?.summary !== undefined) {
    const edited = { ...step, compaction: { trigger: step.compaction.trigger } };
    cases.push({
      name: `${label}: compaction.summary deleted`,
      document: withStep(document, at, index, edited),
      ...(step.error === undefined ? { refused: [own] } : {}),
    });
  }

  return cases;
}

// Each optional field of one action deleted alone. A call left with neither a result nor an error has no state
// the store holds (its record read it finished), so it goes with its marker, and a step's one call with its list.
function actionCases(
  document: SessionDocument,
  at: number,
  index: number,
  step: Step,
  action: Action,
  position: number,
): Case[] {
  const label = `${document.trajectory.trajectories[at]?.trajectory_id ?? at} step ${index + 1}`;
  const own = `${prefix(at)}steps[${index}].actions[${position}]`;
  const marker = (step.content ?? []).findIndex(
    (part) => part.type === "action" && part.action_id === action.action_id,
  );
  const whole = (step.actions ?? []).length === 1 ? `${prefix(at)}steps[${index}].actions` : own;
  const unanswered = [whole, `${prefix(at)}steps[${index}].content[${marker}]`];
  const replace = (edited: Action): SessionDocument =>
    planted(document, ["trajectories", at, "steps", index, "actions", position], edited);
  const deleted = (name: string, edited: Action, refused?: readonly string[]): Case => ({
    name: `${label}: action ${action.action_id} ${name}`,
    document: replace(edited),
    ...(refused === undefined ? {} : { refused }),
  });
  // Once its error goes, a call with no result is unanswered.
  const stays = action.output === undefined ? unanswered : undefined;
  const cases: Case[] = [];
  if ("error" in action) {
    const rest = omit(action, ["errored"]);
    cases.push(
      deleted("error and errored deleted", deleteInUnsafe(rest, ["error"]) as Action, stays),
    );
    cases.push(
      deleted(
        "error deleted alone",
        deleteInUnsafe(action, ["error"]) as Action,
        stays ?? [`${own}.errored`],
      ),
    );
  }
  for (const key of ACTION_OPTIONAL) {
    if (key === "error" || !(key in action)) continue;

    const goes = key === "output" && action.error === undefined ? unanswered : undefined;
    cases.push(deleted(`${key} deleted`, deleteInUnsafe(action, [key]) as Action, goes));
  }

  return cases;
}

/** The blob keys a document still refers to after an edit. */
function referencedBlobs(document: SessionDocument): Sha256Urn[] {
  const digests = document.trajectory.trajectories
    .flatMap((entry) => entry.steps)
    .flatMap((step) => step.content ?? [])
    .flatMap((part) =>
      isAttachment(part) && part.source.digest !== undefined ? [part.source.digest] : [],
    );

  return [...new Set(digests)].sort();
}

/**
 * A user message is one text, then its attachments. Every user step gets every arrangement, from the hand-authored
 * pixel where it has no image: an image appended survives; a second text and an attachment before the text are
 * refused by the part's path, and a step with no text, or no content, whole.
 */
function userCases(document: SessionDocument, at: number, index: number, step: Step): Case[] {
  const label = `${document.trajectory.trajectories[at]?.trajectory_id ?? at} step ${index + 1}`;
  const own = `${prefix(at)}steps[${index}]`;
  const where = `${own}.content`;
  const content = step.content ?? [];
  const bytes = new Uint8Array(Buffer.from(PIXEL, "base64"));
  const digest = sha256Urn(bytes);
  const pixel: ContentPart = {
    type: "image",
    source: { digest, media_type: "image/png", size_bytes: bytes.byteLength, filename: "dot.png" },
  };
  const blobs = new Map([...document.blobs, [digest, bytes]]);
  const arranged = (name: string, parts: readonly ContentPart[], refused?: string[]): Case => ({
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
      [`${where}[${content.length}]`],
    ),
    arranged("image before the text", [...withImage].reverse(), [`${where}[0]`]),
    arranged(
      "text deleted, the image kept",
      withImage.filter((part) => part.type !== "text"),
      [own],
    ),
    arranged("content emptied", [], [own]),
  ];
  cases.push(
    images.length > 0 ? arranged("image deleted", texts) : arranged("image appended", withImage),
  );
  // The store holds an attachment of any mime (2.7.0), each read back as the kind its mime names: a text file, a
  // sound, and a clip appended come back as the document, audio, and video parts they are, and the store fills a
  // document's size from its bytes as it does an image's.
  const note = new Uint8Array(Buffer.from("a note\n"));
  const attached = (
    name: string,
    kind: "document" | "audio" | "video",
    mime: string,
    sized = true,
  ): Case => {
    const made: SessionDocument = {
      ...withStep(document, at, index, {
        ...step,
        content: [
          ...withImage,
          {
            type: kind,
            source: {
              digest: sha256Urn(note),
              media_type: mime,
              ...(sized ? { size_bytes: note.byteLength } : {}),
              filename: `note.${kind}`,
            },
          },
        ],
      }),
      blobs: new Map([...blobs, [sha256Urn(note), note]]),
    };

    return {
      name: `${label}: ${name}`,
      document: made,
      ...(sized ? {} : { expected: storeFilled(made) }),
    };
  };
  cases.push(
    attached("text attachment appended", "document", "text/plain"),
    attached("audio attachment appended", "audio", "audio/wav"),
    attached("video attachment appended", "video", "video/mp4"),
    attached("document attachment appended without its size", "document", "application/pdf", false),
  );
  // The store's attachment name is optional (2.7.0), so an image without a filename comes back without one.
  cases.push(
    arranged(
      "image filename deleted",
      withImage.map((part) => {
        if (part.type !== "image") return part;

        const source = omit(part.source, ["filename"]);

        return { ...part, source };
      }),
    ),
  );

  return cases;
}

// The first call's marker removed: alone, the call stands after the content, where the reader gives its marker
// back (markedStep); among `calls`, it is listed before a call a marker names and goes with the list's order, at
// `firstCall`.
function markerRemovedCase(edit: {
  readonly label: string;
  readonly document: SessionDocument;
  readonly at: number;
  readonly index: number;
  readonly unmarked: Step;
  readonly firstCall: string;
  readonly calls: number;
}): Case {
  const { label, document, at, index, unmarked, firstCall, calls } = edit;
  const edited = withStep(document, at, index, unmarked);
  if (calls > 1) {
    return {
      name: `${label}: marker removed, the call listed before marked ones`,
      document: edited,
      refused: [firstCall],
    };
  }

  return {
    name: `${label}: marker removed, the action standing after the content`,
    document: edited,
    expected: withStep(document, at, index, markedStep(unmarked)).trajectory,
  };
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
      // A response with calls stopped to call tools (the end-state table), so its word follows the call.
      name: `${label}: action appended`,
      document: withStep(document, at, index, {
        ...step,
        content: [...content, { type: "action", action_id: added.action_id }],
        actions: [...actions, added],
        ...(step.stop_reason === "completed" ? { stop_reason: "tools" } : {}),
      }),
    },
  ];
  const firstText = content.findIndex((part) => part.type === "text");
  if (firstText >= 0) {
    // An empty content left behind has no row of its own: the reader gives a message with no parts none.
    cases.push({
      name: `${label}: text part removed`,
      document: withStep(document, at, index, {
        ...step,
        content: content.filter((_part, i) => i !== firstText),
      }),
      ...(content.length === 1 ? { refused: [`${prefix(at)}steps[${index}].content`] } : {}),
    });
  }

  const [firstAction] = actions;
  const marker = content.findIndex(
    (part) => part.type === "action" && part.action_id === firstAction?.action_id,
  );
  // The only call of a step goes with its list, since the reader gives no empty list back.
  const firstCall =
    actions.length === 1
      ? `${prefix(at)}steps[${index}].actions`
      : `${prefix(at)}steps[${index}].actions[0]`;
  if (firstAction !== undefined && firstAction.error === undefined) {
    // A result with no text leaves a completed call with no content, which the harness does not resume: the
    // call goes whole with its marker.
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
      refused: [firstCall, `${prefix(at)}steps[${index}].content[${marker}]`],
    });
  }

  if (firstAction !== undefined) {
    const unmarked = {
      ...step,
      content: content.filter(
        (part) => part.type !== "action" || part.action_id !== firstAction.action_id,
      ),
    };
    cases.push(
      markerRemovedCase({ label, document, at, index, unmarked, firstCall, calls: actions.length }),
    );
    const left = actions.filter((action) => action.action_id !== firstAction.action_id);
    const withoutActions = omit(step, ["actions"]);
    cases.push({
      name: `${label}: action removed`,
      document: withStep(document, at, index, {
        ...withoutActions,
        content: content.filter(
          (part) => part.type !== "action" || part.action_id !== firstAction.action_id,
        ),
        ...(left.length === 0 ? {} : { actions: left }),
      }),
    });
  }

  return cases;
}

/** The document with one trajectory record replaced; the root's title also stands on the session record, which the reader gives from the same row. */
function withTrajectory(
  document: SessionDocument,
  at: number,
  trajectory: TrajectoryRecord,
): AtifTrajectory {
  const entry = document.trajectory.trajectories[at];
  const trajectories: typeof document.trajectory.trajectories = setInUnsafe(
    document.trajectory.trajectories,
    [at, "trajectory"],
    trajectory,
  );
  const sessions = document.trajectory.sessions.map((session) => {
    if (session.session_id !== entry?.trajectory_id) return session;

    const rest = omit(session.session, ["title"]);
    const title = trajectory.title === undefined ? {} : { title: trajectory.title };

    return { ...session, session: { ...rest, ...title } };
  });

  return { ...document.trajectory, sessions, trajectories };
}

/** One field deleted alone: the record as edited, the record the round trip hands back, or the paths it is refused by. */
interface Deleted {
  readonly edited: TrajectoryRecord;
  readonly back: TrajectoryRecord;
  readonly refused?: readonly string[];
}

/**
 * A trajectory field deleted alone. The store cannot leave the title, the start, or the environment empty, so
 * the writer's own value comes back (the session title, the first step's time, the target workspace); a dropped
 * parent link makes the child a second root, which the writer refuses whole.
 */
function trajectoryDeleted(
  entry: TrajectoryWithSteps,
  at: number,
  key: (typeof TRAJECTORY_OPTIONAL)[number],
): Deleted {
  const edited = omit(entry.trajectory, [key]);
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
      return { edited, back: edited, refused: [`trajectories[${at}]`] };
  }
}

/** An agent field deleted alone: the model column is left empty, the version is the retained mark's, else the profile's, whatever the agent says. */
function agentDeleted(entry: TrajectoryWithSteps, key: (typeof AGENT_OPTIONAL)[number]): Deleted {
  const agent = omit(entry.trajectory.agent, [key]);
  const edited = { ...entry.trajectory, agent };
  switch (key) {
    case "version":
      return {
        edited,
        back: { ...edited, agent: { ...agent, version: writtenVersion(entry.trajectory) } },
      };
    case "model": {
      const filled = filledAgentModel(entry.steps);

      return {
        edited,
        back: {
          ...edited,
          agent: { ...agent, ...(filled === undefined ? {} : { model: filled }) },
        },
      };
    }
  }
}

// The agent model the store gives back where the document names none: the newest agent step's, as a resume
// takes it (GAPS `atif-fields`, the store's own on read back).
function filledAgentModel(steps: readonly Step[]): Step["model"] {
  return steps.findLast((step) => step.source === "agent" && step.model !== undefined)?.model;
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
    // The session's directory is the placement's workspace (GAPS `atif-fields`, the store's own on read back), so
    // an edited cwd comes back as the one the write claimed.
    if (trajectory.environments?.[0]?.cwd !== undefined) {
      cases.push({
        name: `${label}: environments[0].cwd edited`,
        document: {
          blobs: document.blobs,
          trajectory: withTrajectory(document, at, {
            ...trajectory,
            environments: [{ ...trajectory.environments[0], cwd: "/home/example/elsewhere" }],
          }),
        },
        expected: withTrajectory(document, at, trajectory),
      });
    }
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
        trajectoryDeleted(entry, at, key),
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

/** Where the shapes the compound cases edit sit in a source: the step indexes, stated per source. */
interface Shape {
  readonly user: number;
  /** An agent step whose first marker, at `marker` in its content, names `actions[0]`, a completed call. */
  readonly agent: number;
  readonly marker: number;
  /** An agent step carrying an error with a code, where the source has one. */
  readonly errored?: number;
  /** An agent step whose `actions[failedCall.action]` is a failed call with no result. */
  readonly failedCall: { readonly step: number; readonly action: number };
  readonly failed: number;
  readonly completed: number;
}

const MISSING_BLOB = `urn:sha256:${"1".repeat(64)}` as const;

/**
 * The compound shapes, each with the paths the refusal names stated outright: a result with no text, a metrics
 * record the columns cannot hold as given, a model or a provider the rows cannot spell, an error the store would
 * fill in, a record refused whole with fields under it, a second marker, a duplicated record, and a blob the
 * document lacks. Each writes once refused, then less what it named.
 */
function compoundCases(document: SessionDocument, shape: Shape): Case[] {
  const [root] = document.trajectory.trajectories;
  const label = root?.trajectory_id ?? "document";
  const stepAt = (index: number): Step => {
    const step = root?.steps[index];
    if (step === undefined) throw new Error(`${label} has no step ${index}`);

    return step;
  };
  const edited = (index: number, edit: (step: Step) => Step): SessionDocument =>
    withStep(document, 0, index, edit(stepAt(index)));
  const withFirstAction = (step: Step, edit: (action: Action) => Action): Step =>
    updateInUnsafe(step, ["actions", 0], edit) as Step;
  const header = (edit: (trajectory: TrajectoryRecord) => TrajectoryRecord): SessionDocument => ({
    blobs: document.blobs,
    trajectory: withTrajectory(document, 0, edit(root?.trajectory ?? { agent: { name: "x" } })),
  });
  const named = (name: string, edit: SessionDocument, refused?: string[]): Case => ({
    name: `${label}: ${name}`,
    document: edit,
    ...(refused === undefined ? {} : { refused }),
  });
  const agent = `steps[${shape.agent}]`;
  const user = `steps[${shape.user}]`;
  const failed = `steps[${shape.failed}]`;
  const completed = `steps[${shape.completed}]`;
  const agentContent = stepAt(shape.agent).content ?? [];
  const userContent = stepAt(shape.user).content ?? [];
  const userImage = userContent.find((part): part is MediaPart => part.type === "image");
  const firstAction = stepAt(shape.agent).actions?.[0];
  const failedCall = `steps[${shape.failedCall.step}].actions[${shape.failedCall.action}]`;
  const withFailedCall = (edit: (action: Action) => Action): SessionDocument =>
    edited(
      shape.failedCall.step,
      (step) => updateInUnsafe(step, ["actions", shape.failedCall.action], edit) as Step,
    );
  const unanswered = (action: Action): Action => {
    const rest = omit(action, ["output", "error", "errored", "end_time"]);

    return rest;
  };
  // The call's record as read, its state left in one of the unfinished states the store has for such a call:
  // running with its input, or streaming with the input text received so far and no arguments.
  // The record's state as the store holds the status given: its status and input, over which the patch goes,
  // and nothing of the state it had (a result, an error) that another status does not hold.
  const withState = (action: Action, patch: JsonObject): Action => {
    const payload = action.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {};
    const record = (payload.record ?? {}) as JsonObject;
    const state = (record.state ?? {}) as JsonObject;
    const kept: JsonObject = pick(state, ["status", "input"]);

    return {
      ...action,
      extensions: {
        [VERBATIM_EXTENSION_NAMESPACE]: {
          ...payload,
          record: { ...record, state: { ...kept, ...patch } },
        },
      },
    };
  };
  const runningAsRead = (action: Action): Action =>
    withState(unanswered(action), { status: "running", metadata: {} });
  // The record's state replaced whole: running with its input and nothing else, the metadata the store requires gone.
  const runningBare = (action: Action): Action => {
    const bare = unanswered(action);
    const payload = bare.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {};
    const record = (payload.record ?? {}) as JsonObject;
    const state = (record.state ?? {}) as JsonObject;

    return {
      ...bare,
      extensions: {
        [VERBATIM_EXTENSION_NAMESPACE]: {
          ...payload,
          record: { ...record, state: { status: "running", input: state.input ?? {} } },
        },
      },
    };
  };
  const streamingAsRead = (action: Action): Action => {
    const rest = omit(unanswered(action), ["arguments"]);

    return withState(rest, { status: "streaming", input: "{" });
  };
  // The step's record as read, with keys of it replaced: its row's status word, its row's id.
  const withRecord = (step: Step, patch: JsonObject): Step => {
    const payload = step.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {};
    const record = (payload.record ?? {}) as JsonObject;

    return {
      ...step,
      extensions: {
        [VERBATIM_EXTENSION_NAMESPACE]: { ...payload, record: { ...record, ...patch } },
      },
    };
  };
  const withStatus = (step: Step, status: string): Step => withRecord(step, { status });
  // A running compaction row holds the summary so far and no usage, model, credential, or native data (2.7.0),
  // so a completed record restated as running sheds those keys with the status; one keeping them is a shape off
  // the reader's, which record-schema.test.ts and retained.test.ts pin.
  const asRunning = (step: Step): Step => {
    const payload = step.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {};
    const record = isJsonObject(payload.record) ? payload.record : {};
    const bare = omit(record, ["model", "credentialID", "native", "cost", "tokens"]);

    return {
      ...step,
      extensions: {
        [VERBATIM_EXTENSION_NAMESPACE]: { ...payload, record: { ...bare, status: "running" } },
      },
    };
  };
  const recordIdOf = (step: Step): string => {
    const id = ((step.extensions?.[VERBATIM_EXTENSION_NAMESPACE]?.record ?? {}) as JsonObject).id;
    if (typeof id !== "string") throw new Error(`${label}: the step carries no record id`);

    return id;
  };
  const failedStep = stepAt(shape.failedCall.step);
  const failedAction = failedStep.actions?.[shape.failedCall.action];
  const failedMarker = (failedStep.content ?? []).findIndex(
    (part) => part.type === "action" && part.action_id === failedAction?.action_id,
  );
  const failedCallWhole = [
    (failedStep.actions ?? []).length === 1
      ? `steps[${shape.failedCall.step}].actions`
      : failedCall,
    `steps[${shape.failedCall.step}].content[${failedMarker}]`,
  ];
  // The list goes whole with its only call, since the reader gives no empty list back.
  const firstCall =
    (stepAt(shape.agent).actions ?? []).length === 1 ? `${agent}.actions` : `${agent}.actions[0]`;
  // A record off the reader's shape goes whole, and the map with it, verbatim's namespace being its only entry.
  const recordWhole = (owner: string): string => `${owner}.extensions`;
  const recordId = `${completed}.extensions[${JSON.stringify(VERBATIM_EXTENSION_NAMESPACE)}].record.id`;
  const metrics = (record: Step["metrics"], name: string): Case =>
    named(
      `${agent} metrics ${name}`,
      edited(shape.agent, (step) => ({ ...step, metrics: record })),
      [`${agent}.metrics`],
    );
  const agentText = agentContent.findIndex((part) => part.type === "text");
  const surrogate = "a\uD800b";
  const emptyBlob = new Uint8Array();
  const withEmptyBlob = (made: SessionDocument): SessionDocument => ({
    ...made,
    blobs: new Map([...made.blobs, [sha256Urn(emptyBlob), emptyBlob]]),
  });
  const withText = (step: Step, text: string): Step => ({
    ...step,
    content:
      agentText === -1
        ? [...(step.content ?? []), { type: "text", text }]
        : updateInUnsafe(step.content ?? [], [agentText], (part: ContentPart) =>
            part.type === "text" ? { ...part, text } : part,
          ),
  });
  const textAt = agentText === -1 ? agentContent.length : agentText;
  const appended =
    (part: ContentPart): ((step: Step) => Step) =>
    (step) => ({
      ...step,
      content: [...(step.content ?? []), part],
    });
  const appendedAt = `${agent}.content[${agentContent.length}]`;
  const twoCalls = failedStep.actions ?? [];
  const markerOf = (id: string): number =>
    (failedStep.content ?? []).findIndex((part) => part.type === "action" && part.action_id === id);
  const cases: Case[] = [
    named(
      `${agent} call given an empty result`,
      edited(shape.agent, (step) => withFirstAction(step, (action) => ({ ...action, output: [] }))),
      [firstCall, `${agent}.content[${shape.marker}]`],
    ),
    // The store holds a running call with its metadata (2.7.0): a record naming the state without it is no state
    // the store holds, so the call is as unanswered as one with no record.
    named(
      `${agent} call left running as read without metadata`,
      edited(shape.agent, (step) => withFirstAction(step, runningBare)),
      [firstCall, `${agent}.content[${shape.marker}]`],
    ),
    // The store's parts are text, reasoning with a text, and tool: a data part spelling any other row has none.
    named(
      `${agent} data part outside the store's union`,
      edited(shape.agent, appended({ type: "data", data: { type: "custom" } })),
      [appendedAt],
    ),
    named(
      `${agent} reasoning part without a text`,
      edited(shape.agent, appended({ type: "data", data: { type: "reasoning" } })),
      [appendedAt],
    ),
    named(
      `${agent} reasoning part with a key the row lacks`,
      edited(
        shape.agent,
        appended({ type: "data", data: { type: "reasoning", text: "r", extra: 1 } }),
      ),
      [`${appendedAt}.data.extra`],
    ),
    named(
      `${agent} reasoning part with a time the row cannot hold`,
      edited(
        shape.agent,
        appended({ type: "data", data: { type: "reasoning", text: "r", time: "x" } }),
      ),
      [`${appendedAt}.data.time`],
    ),
    named(
      `${agent} reasoning part appended`,
      edited(
        shape.agent,
        appended({
          type: "data",
          data: { type: "reasoning", text: "r", time: { created: 1736935202100 } },
        }),
      ),
    ),
    // An empty content, like an empty list of calls, has no row of its own; an empty input is what the store
    // writes for a call with no arguments, and the reader gives none back.
    named(
      `${agent} call given empty arguments`,
      edited(shape.agent, (step) =>
        withFirstAction(step, (action) => ({ ...action, arguments: {} })),
      ),
      [`${agent}.actions[0].arguments`],
    ),
    named(
      `${completed} record id empty`,
      edited(shape.completed, (step) => withRecord(step, { id: "" })),
      [recordId],
    ),
    // The store writes JSON in UTF-8 columns: a negative zero, an integer past 2^53, and a lone surrogate come
    // back changed, so each is refused where it stands, or takes the record that cannot stand without it.
    named(
      `${agent} call argument of negative zero`,
      edited(shape.agent, (step) =>
        withFirstAction(step, (action) => ({
          ...action,
          arguments: { ...action.arguments, zero: -0 },
        })),
      ),
      [`${agent}.actions[0].arguments.zero`],
    ),
    named(
      `${agent} record metadata holding an integer past 2^53`,
      edited(shape.agent, (step) => withRecord(step, { metadata: { big: 2 ** 53 + 2 } })),
      [recordWhole(agent)],
    ),
    named(
      `${agent} reasoning time created of negative zero`,
      edited(
        shape.agent,
        appended({ type: "data", data: { type: "reasoning", text: "r", time: { created: -0 } } }),
      ),
      [`${appendedAt}.data.time`],
    ),
    named(
      `${agent} reasoning record with its native as a string`,
      edited(
        shape.agent,
        appended({
          type: "data",
          data: { type: "reasoning", text: "r" },
          extensions: {
            [VERBATIM_EXTENSION_NAMESPACE]: {
              record: { inline: agentContent.length, type: "reasoning", text: "r", native: "x" },
            },
          },
        }),
      ),
      [recordWhole(appendedAt)],
    ),
    metrics({ input_tokens: 2 ** 53 + 2, output_tokens: 1 }, "with a count past 2^53"),
    // A result whose only text the store would give back changed leaves the call no result: it goes with its
    // marker in the one pass.
    named(
      `${agent} result of one text with a lone surrogate`,
      edited(shape.agent, (step) =>
        withFirstAction(step, (action) => ({
          ...action,
          output: [{ type: "text", text: surrogate }],
        })),
      ),
      [firstCall, `${agent}.content[${shape.marker}]`],
    ),
    named(
      `${user} attachment of an empty blob with a size of negative zero`,
      withEmptyBlob(
        edited(shape.user, (step) => ({
          ...step,
          content: [
            ...userContent,
            {
              type: "image",
              source: { digest: sha256Urn(emptyBlob), media_type: "image/png", size_bytes: -0 },
            },
          ],
        })),
      ),
      [`${user}.content[${userContent.length}].source.size_bytes`],
    ),
    // A call that goes on its own account is no part of the markers' order: the one that stays stands in its place.
    named(
      `${agent} unanswered call listed before the one its marker follows`,
      edited(shape.agent, (step) => ({
        ...step,
        content: [...(step.content ?? []), { type: "action", action_id: "call_unanswered" }],
        actions: [
          { action_id: "call_unanswered", name: "shell", arguments: {} },
          ...(step.actions ?? []),
        ],
      })),
      [`${agent}.actions[0]`, appendedAt],
    ),
    named(
      `${agent} text with a lone surrogate`,
      edited(shape.agent, (step) => withText(step, surrogate)),
      [`${agent}.content[${textAt}]`],
    ),
    named(
      `${user} text with a lone surrogate`,
      edited(shape.user, (step) => ({
        ...step,
        content: (step.content ?? []).map((part) =>
          part.type === "text" ? { ...part, text: surrogate } : part,
        ),
      })),
      [user],
    ),
    named(
      `${completed} summary with a lone surrogate`,
      edited(shape.completed, (step) => ({
        ...step,
        compaction: { ...step.compaction, summary: surrogate },
      })),
      [completed],
    ),
    metrics({ input_tokens: -0, output_tokens: 1 }, "with a negative zero count"),
    // The store places calls in their markers' order and the reader gives them back so: a list that orders two
    // calls otherwise keeps the longest run that agrees and loses the rest with their markers.
    ...(twoCalls.length === 2
      ? [
          named(
            `steps[${shape.failedCall.step}] calls swapped under their markers`,
            edited(shape.failedCall.step, (step) => ({
              ...step,
              actions: [...(step.actions ?? [])].reverse(),
            })),
            [
              `steps[${shape.failedCall.step}].actions[1]`,
              `steps[${shape.failedCall.step}].content[${markerOf(twoCalls[0]?.action_id ?? "")}]`,
            ],
          ),
        ]
      : []),
    named(
      `${agent} call left with neither a result nor an error`,
      edited(shape.agent, (step) => withFirstAction(step, unanswered)),
      [firstCall, `${agent}.content[${shape.marker}]`],
    ),
    named(
      `${agent} call left running as read`,
      edited(shape.agent, (step) => withFirstAction(step, runningAsRead)),
    ),
    named(
      `${agent} call left streaming as read`,
      edited(shape.agent, (step) => withFirstAction(step, streamingAsRead)),
    ),
    named(
      `${agent} streaming call given arguments`,
      edited(shape.agent, (step) =>
        withFirstAction(step, (action) => ({
          ...streamingAsRead(action),
          arguments: { command: "ls" },
        })),
      ),
      [`${agent}.actions[0].arguments`],
    ),
    named(
      `${agent} call renamed`,
      edited(shape.agent, (step) =>
        withFirstAction(step, (action) => ({ ...action, name: `${action.name}-renamed` })),
      ),
    ),
    named(
      `${agent} given an empty list of calls`,
      edited(shape.agent, (step) => ({
        ...step,
        content: (step.content ?? []).filter((part) => part.type !== "action"),
        actions: [],
      })),
      [`${agent}.actions`],
    ),
    named(
      `${failedCall} error without a code`,
      withFailedCall((action) => ({ ...action, error: { message: "boom" } })),
      failedCallWhole,
    ),
    named(
      `${failedCall} error without a message`,
      withFailedCall((action) => ({ ...action, error: { code: "x" } })),
      failedCallWhole,
    ),
    named(
      `${failedCall} error without a code, given an empty result`,
      withFailedCall((action) => ({ ...action, error: { message: "boom" }, output: [] })),
      failedCallWhole,
    ),
    named(
      `${completed} compaction left running as read`,
      edited(shape.completed, (step) => asRunning(omit(step, ["metrics"]))),
    ),
    named(`${completed} running compaction with usage`, edited(shape.completed, asRunning), [
      `${completed}.metrics`,
    ]),
    named(
      `${completed} record naming a state the store lacks`,
      edited(shape.completed, (step) => withStatus(step, "queued")),
      [recordWhole(completed)],
    ),
    named(
      `${completed} running compaction with an error and usage`,
      edited(shape.completed, (step) => asRunning({ ...step, error: { code: "x", message: "m" } })),
      [`${completed}.error`, `${completed}.metrics`],
    ),
    named(
      `${completed} record id of ${agent}'s step`,
      edited(shape.completed, (step) => withRecord(step, { id: recordIdOf(stepAt(shape.agent)) })),
      [recordId],
    ),
    named(
      `${agent} streaming call with an object input under the record`,
      edited(shape.agent, (step) =>
        withFirstAction(step, (action) => withState(streamingAsRead(action), { input: {} })),
      ),
      [firstCall, `${agent}.content[${shape.marker}]`],
    ),
    named(
      `${agent} streaming call with no input under the record`,
      edited(shape.agent, (step) =>
        withFirstAction(step, (action) => {
          const streaming = streamingAsRead(action);
          const payload = streaming.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {};
          const record = (payload.record ?? {}) as JsonObject;
          const state = omit(record.state as JsonObject, ["input"]);

          return {
            ...streaming,
            extensions: {
              [VERBATIM_EXTENSION_NAMESPACE]: { ...payload, record: { ...record, state } },
            },
          };
        }),
      ),
      [firstCall, `${agent}.content[${shape.marker}]`],
    ),
    named(
      `${failedCall} failed call given an empty result`,
      withFailedCall((action) => ({ ...action, output: [] })),
      [`${failedCall}.output`],
    ),
    named(
      `${failedCall} failed call given a data result`,
      withFailedCall((action) => ({ ...action, output: [{ type: "data", data: { a: 1 } }] })),
      [`${failedCall}.output`],
    ),
    named(
      `${failed} compaction error deleted`,
      edited(shape.failed, (step) => omit(step, ["error"])),
      [failed],
    ),
    metrics({ cache_read_tokens: 100 }, "with the cache count alone"),
    metrics({ input_tokens: 5 }, "with the input count alone"),
    metrics(
      { input_tokens: 50, output_tokens: 1, cache_read_tokens: 100 },
      "input below the cache counts",
    ),
    metrics(
      { input_tokens: 50, output_tokens: 1, reasoning_tokens: 5 },
      "output below the reasoning count",
    ),
    metrics({ input_tokens: 0, output_tokens: 0 }, "of zeros"),
    metrics({}, "empty"),
    named(
      `${completed} compaction.trigger outside the store's reasons`,
      edited(shape.completed, (step) => ({
        ...step,
        compaction: { ...step.compaction, trigger: "limit" },
      })),
      [`${completed}.compaction.trigger`],
    ),
    named(
      `${agent} model.provider empty`,
      edited(shape.agent, (step) => ({ ...step, model: { ...step.model, provider: "" } })),
      [`${agent}.model.provider`],
    ),
    named(
      `${agent} model nameless beside the agent's`,
      edited(shape.agent, (step) => ({ ...step, model: { provider: OWN_PROVIDER } })),
      [`${agent}.model`],
    ),
    named(
      `${agent} model empty`,
      edited(shape.agent, (step) => ({ ...step, model: {} })),
      [`${agent}.model`],
    ),
    named(
      "agent.model nameless beside the steps'",
      header((trajectory) => ({
        ...trajectory,
        agent: { ...trajectory.agent, model: { provider: "other" } },
      })),
      ["agent.model"],
    ),
    named(
      `${user} error and metrics, with a namespace under the error`,
      edited(shape.user, (step) => ({
        ...step,
        error: { code: "x", message: "m", extensions: { "example.com": {} } },
        metrics: { input_tokens: 1, output_tokens: 1 },
      })),
      [`${user}.error`, `${user}.metrics`],
    ),
    named(
      `${completed} error beside the summary, with a namespace under it`,
      edited(shape.completed, (step) => ({
        ...step,
        error: { code: "x", message: "m", extensions: { "example.com": {} } },
      })),
      [`${completed}.error`],
    ),
    named(
      `${user} textless, with a compaction`,
      edited(shape.user, (step) => ({ ...step, content: [], compaction: { trigger: "auto" } })),
      [user],
    ),
    named(
      `${agent} second marker naming the first call`,
      edited(shape.agent, (step) => ({
        ...step,
        content: [...agentContent, { type: "action", action_id: firstAction?.action_id ?? "" }],
      })),
      [`${agent}.content[${agentContent.length}]`],
    ),
    named(
      `${user} image whose blob the document lacks`,
      edited(shape.user, (step) => ({
        ...step,
        content: [
          ...userContent,
          { type: "image", source: { digest: MISSING_BLOB, media_type: "image/png" } },
        ],
      })),
      [`${user}.content[${userContent.length}]`],
    ),
    // The store holds an attachment by its mime, and the reader gives it back as the kind the mime names: a part
    // of another kind would read back changed, so it goes whole, whichever side disagrees.
    ...(userImage === undefined
      ? []
      : [
          named(
            `${user} document part whose mime names an image`,
            edited(shape.user, (step) => ({
              ...step,
              content: [...userContent, { type: "document", source: userImage.source }],
            })),
            [`${user}.content[${userContent.length}]`],
          ),
          named(
            `${user} image part whose mime names a document`,
            edited(shape.user, (step) => ({
              ...step,
              content: [
                ...userContent,
                { type: "image", source: { ...userImage.source, media_type: "text/plain" } },
              ],
            })),
            [`${user}.content[${userContent.length}]`],
          ),
          // The store holds an attachment by its mime: one it would give back changed takes the part.
          named(
            `${user} image part whose mime holds a lone surrogate`,
            edited(shape.user, (step) => ({
              ...step,
              content: [
                ...userContent,
                {
                  type: "image",
                  source: { ...userImage.source, media_type: `image/${surrogate}` },
                },
              ],
            })),
            [`${user}.content[${userContent.length}]`],
          ),
        ]),
    named(
      `${failed} error without a message`,
      edited(shape.failed, (step) => ({ ...step, error: { code: "x" } })),
      [failed],
    ),
    named(
      `${failed} error.code deleted`,
      edited(shape.failed, (step) => {
        const error = step.error === undefined ? {} : omit(step.error, ["code"]);

        return { ...step, error };
      }),
      [failed],
    ),
    named(
      `${agent} error empty`,
      edited(shape.agent, (step) => ({ ...step, error: {} })),
      [`${agent}.error`],
    ),
    named(
      `${agent} call error without a code`,
      edited(shape.agent, (step) =>
        withFirstAction(step, (action) => ({ ...action, errored: true, error: { message: "m" } })),
      ),
      [`${agent}.actions[0].error`, `${agent}.actions[0].errored`],
    ),
    named(
      `${agent} call error without a message`,
      edited(shape.agent, (step) =>
        withFirstAction(step, (action) => ({ ...action, errored: true, error: { code: "x" } })),
      ),
      [`${agent}.actions[0].error`, `${agent}.actions[0].errored`],
    ),
  ];
  if (shape.errored !== undefined) {
    cases.push(
      named(
        `steps[${shape.errored}] error.code deleted`,
        edited(shape.errored, (step) => {
          const error = step.error === undefined ? {} : omit(step.error, ["code"]);

          return { ...step, error };
        }),
        [`steps[${shape.errored}].error`],
      ),
    );
  }

  const child = document.trajectory.trajectories[1];
  if (child !== undefined) {
    const trajectories = [...document.trajectory.trajectories, { ...child }];
    cases.push(
      named(
        "child trajectory record duplicated",
        { blobs: document.blobs, trajectory: { ...document.trajectory, trajectories } },
        [`trajectories[${trajectories.length - 1}]`],
      ),
    );
  }

  return cases;
}

// A step as the store gives it back once a drop left a field it answers for: a compaction's trigger, an
// attachment's size from its blob, a step's model or provider from the agent's or the plug-in's, and the errored
// flag beside an error.
function storeFilledStep(
  step: Step,
  agentModel: Step["model"],
  blobs: SessionDocument["blobs"],
): Step {
  if (step.source === "system" && step.compaction !== undefined) {
    return { ...step, compaction: { trigger: "auto", ...step.compaction } };
  }
  if (step.source === "user") {
    const content = step.content?.map((part) => {
      const bytes = isAttachment(part) ? blobs.get(part.source.digest ?? MISSING_BLOB) : undefined;

      return isAttachment(part) && bytes !== undefined
        ? { ...part, source: { size_bytes: bytes.byteLength, ...part.source } }
        : part;
    });

    return content === undefined ? step : { ...step, content };
  }
  if (step.source !== "agent") return step;

  const model =
    step.model === undefined
      ? agentModel
      : {
          ...step.model,
          provider: step.model.provider ?? agentModel?.provider ?? OWN_PROVIDER,
        };
  const actions = step.actions?.map((action) =>
    action.error !== undefined && action.errored === undefined
      ? { ...action, errored: true }
      : action,
  );

  return {
    ...step,
    ...(model === undefined ? {} : { model }),
    ...(actions === undefined ? {} : { actions }),
  };
}

/**
 * The document less what a refusal named, as the store gives it back: where a drop left a field the store
 * answers for, the store's own stands (GAPS `atif-fields`, the store's own on read back), and the agent's version
 * is the one the row took (`writtenVersion`).
 */
function storeFilled(document: SessionDocument): AtifTrajectory {
  return {
    ...document.trajectory,
    trajectories: document.trajectory.trajectories.map((entry) => {
      const agentModel = entry.trajectory.agent.model ?? filledAgentModel(entry.steps);
      const filledAgent =
        agentModel === undefined
          ? undefined
          : { ...agentModel, provider: agentModel.provider ?? OWN_PROVIDER };

      return {
        ...entry,
        trajectory: {
          ...entry.trajectory,
          agent: {
            ...entry.trajectory.agent,
            version: writtenVersion(entry.trajectory),
            ...(filledAgent === undefined ? {} : { model: filledAgent }),
          },
        },
        steps: entry.steps.map((step) => storeFilledStep(step, filledAgent, document.blobs)),
      };
    }),
  };
}

// The retained columns the store binds to nothing, by the row they ride on: a session's unbound columns by its
// id, and a message's metadata, agents, and skills by its id. The round trip compares exposed ATIF
// (withoutNamespace) against the store's fills (storeFilled), so a loss confined to such a column would pass it;
// these are held equal to the written document's, a row the writer minted anew (no id, or an edited one) aside.
// A column bound to a value (a call's metadata, a response's credential) is edited-rows.test.ts's to pin, since an edit
// may rightly drop it.
function unboundColumns(trajectory: AtifTrajectory): Map<string, unknown> {
  const columns = new Map<string, unknown>();
  for (const entry of trajectory.trajectories) {
    const session = verbatimExtension("trajectory", entry.trajectory)?.record;
    if (isJsonObject(session)) {
      columns.set(`session ${entry.trajectory_id}`, pick(session, SESSION_UNBOUND));
    }
    for (const step of entry.steps) {
      const record = verbatimExtension("step", step)?.record;
      if (isJsonObject(record) && typeof record.id === "string") {
        columns.set(`message ${record.id}`, pick(record, ["metadata", "agents", "skills"]));
      }
    }
  }

  return columns;
}

function expectUnboundColumns(written: AtifTrajectory, back: AtifTrajectory, label: string): void {
  const after = unboundColumns(back);
  for (const [row, columns] of unboundColumns(written)) {
    if (after.has(row)) expect(after.get(row), `${label}: ${row}`).toEqual(columns);
  }
}

async function roundTrip(document: SessionDocument): Promise<SessionDocument> {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-edit-"));

  const files = await write(document, PROFILE, placedAt(home.path, WORKSPACE));

  return await readStore(home.path, files.sessionId);
}

/**
 * A step model's provider deleted alone comes back as the agent's provider; the agent's deleted comes back as
 * the one its name resolves to, or leaves the document unwritable by that path where no entry lists the name; and
 * the step's deleted with the agent's model leaves a step no provider reaches, unwritable by the step's path, since
 * every stored message names a provider.
 */
function providerCases(document: SessionDocument): Case[] {
  const cases: Case[] = [];
  document.trajectory.trajectories.forEach((entry, at) => {
    const index = entry.steps.findIndex((step) => step.model?.provider !== undefined);
    const step = entry.steps[index];
    if (step?.model === undefined) return;

    const model = omit(step.model, ["provider"]);
    const agentProvider = entry.trajectory.agent.model?.provider;
    const label = `${entry.trajectory_id} step ${index + 1}`;
    cases.push({
      name: `${label}: model.provider deleted`,
      document: withStep(document, at, index, { ...step, model }),
      expected: withStep(document, at, index, {
        ...step,
        model: { ...model, provider: agentProvider ?? OWN_PROVIDER },
      }).trajectory,
    });

    const agentModel = entry.trajectory.agent.model;
    if (agentModel?.provider !== undefined) {
      const agentModelKept = omit(agentModel, ["provider"]);
      const edited = {
        ...entry.trajectory,
        agent: { ...entry.trajectory.agent, model: agentModelKept },
      };
      // The fixtures' agents name `example-model`, which no provider entry lists, so the deleted provider resolves
      // to none and the document is unwritable by that path (a name an entry lists would come back under it).
      if (agentModelKept.name !== "example-model") {
        throw new Error(`${label}: the fixture's agent names ${String(agentModelKept.name)}`);
      }
      const path = `${prefix(at)}agent.model.provider`;
      cases.push({
        name: `${entry.trajectory_id}: agent.model.provider deleted`,
        document: { blobs: document.blobs, trajectory: withTrajectory(document, at, edited) },
        unwritable: path,
      });
      // An empty provider is refused by its path; the document less it resolves as a deleted one does.
      cases.push({
        name: `${entry.trajectory_id}: agent.model.provider empty`,
        document: {
          blobs: document.blobs,
          trajectory: withTrajectory(document, at, {
            ...edited,
            agent: { ...edited.agent, model: { ...agentModelKept, provider: "" } },
          }),
        },
        refused: [path],
        unwritable: path,
      });
    }

    const agent = omit(entry.trajectory.agent, ["model"]);
    const agentless = withStep(document, at, index, { ...step, model });
    cases.push({
      name: `${label}: model.provider deleted, agent.model deleted`,
      document: {
        blobs: document.blobs,
        trajectory: withTrajectory(agentless, at, { ...entry.trajectory, agent }),
      },
      unwritable: `${prefix(at)}steps[${index}].model.provider`,
    });
  });

  return cases;
}

function casesOf(source: SessionDocument, shape: Shape): Case[] {
  return [
    ...trajectoryCases(source),
    ...providerCases(source),
    ...uncarriedCases(source),
    ...ownedCases(source),
    ...compoundCases(source, shape),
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
const SOURCE_SHAPE: Shape = {
  user: 0,
  agent: 1,
  marker: 1,
  failedCall: { step: 2, action: 1 },
  failed: 7,
  completed: 8,
};
const FOREIGN_SHAPE: Shape = {
  user: 0,
  agent: 1,
  marker: 1,
  errored: 2,
  failedCall: { step: 1, action: 1 },
  failed: 4,
  completed: 5,
};
const CASES: Case[] = [...casesOf(SOURCE, SOURCE_SHAPE), ...casesOf(FOREIGN_STORED, FOREIGN_SHAPE)];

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

// A refused case is the one-pass contract: the typed refusal names the stated paths, the walk names them in one pass
// with none under another, and the document less them writes and reads back as given, the store's own fills aside.
for (const entry of CASES) {
  test(`edit survives the store: ${entry.name}`, async () => {
    if (entry.unwritable !== undefined && entry.refused === undefined) {
      const thrown = await roundTrip(entry.document).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(thrown, entry.name).toBeInstanceOf(UnwritableDocumentError);
      expect((thrown as UnwritableDocumentError).path).toBe(entry.unwritable);
      expect(() =>
        walk(entry.document, {
          home: WORKSPACE,
          userHome: WORKSPACE,
          workspace: WORKSPACE,
          tree: WORKSPACE,
        }),
      ).toThrow(UnwritableDocumentError);
      return;
    }
    if (entry.refused !== undefined) {
      const error = await roundTrip(entry.document).then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
      // The admit runs the walk to its fixed point, so a document unwritable less the refused paths is refused
      // whole by the write itself; the one-pass walk below still names the paths.
      if (entry.unwritable === undefined) {
        expect(error, entry.name).toBeInstanceOf(UnsupportedFieldsError);
        expect((error as UnsupportedFieldsError).paths.toSorted()).toEqual(
          [...entry.refused].toSorted(),
        );
      } else {
        expect(error, entry.name).toBeInstanceOf(UnwritableDocumentError);
        expect((error as UnwritableDocumentError).path).toBe(entry.unwritable);
      }
      const { paths, reduced } = expectOnePass(
        (document) => unsupportedFields(document, entry.document.blobs),
        entry.document.trajectory,
        entry.name,
        entry.unwritable,
      );
      expect([...new Set(paths)].toSorted()).toEqual([...entry.refused].toSorted());
      const less = { blobs: entry.document.blobs, trajectory: reduced };
      if (entry.unwritable !== undefined) {
        const thrown = await roundTrip(less).then(
          () => undefined,
          (error: unknown) => error,
        );
        expect(thrown, entry.name).toBeInstanceOf(UnwritableDocumentError);
        expect((thrown as UnwritableDocumentError).path).toBe(entry.unwritable);
        return;
      }
      const back = await roundTrip(less);
      expect(withoutNamespace(back.trajectory)).toEqual(withoutNamespace(storeFilled(less)));
      expect([...back.blobs.keys()].sort()).toEqual(referencedBlobs(less));
      expectUnboundColumns(reduced, back.trajectory, entry.name);
      return;
    }

    const back = await roundTrip(entry.document);
    const expected = entry.expected ?? entry.document.trajectory;
    expect(withoutNamespace(back.trajectory)).toEqual(withoutNamespace(expected));
    expect([...back.blobs.keys()].sort()).toEqual(referencedBlobs(entry.document));
    expectUnboundColumns(entry.document.trajectory, back.trajectory, entry.name);
  });
}

test("a foreign document with every optional field present reads back as itself plus the namespace, the session record's derived fields left to the file", async () => {
  const document = FOREIGN;
  const back = FOREIGN_STORED;
  // The record's declared start equals the file's derivation, so the writer passes it, and the reader declares
  // none: the file fills the session's start, end, and rollup on `from`.
  const sessions = document.trajectory.sessions.map((record) => ({
    ...record,
    session: omit(record.session, SESSION_DERIVED),
  }));
  expect(withoutNamespace(back.trajectory)).toEqual({ ...document.trajectory, sessions });
  expect([...back.blobs.keys()]).toEqual([...document.blobs.keys()]);
});
