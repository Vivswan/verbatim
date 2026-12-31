// Edited fields survive the store or receive a refusal naming their path, fields the store has no home for are
// refused, and unchanged rows stay identical; rules below. The comparison here is the test's own, not the
// writer's: verbatim's extensions aside, every field as given, each time by its exact instant, each signature by
// its text, so a loss the writer's own check could share goes unshared.
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { deleteInUnsafe, getInUnsafe, setInUnsafe } from "@thi.ng/paths";
import { cartesianProduct, omit } from "es-toolkit";
import { markedStep } from "../../../../src/atif/document/model.ts";
import type { ContentPart, Step, Trajectory } from "../../../../src/atif/document/records.ts";
import {
  VERBATIM_EXTENSION_NAMESPACE,
  verbatimExtension,
} from "../../../../src/atif/document/records.ts";
import { compareTimestamps } from "../../../../src/atif/document/util.ts";
import {
  HARNESS_NAME,
  KIND_OF_TYPE,
  STEP_TYPE,
  STORE_VERSION,
} from "../../../../src/harnesses/antigravity/harness/records.ts";
import { readTrajectory } from "../../../../src/harnesses/antigravity/session/read.ts";
import { storedRecord } from "../../../../src/harnesses/antigravity/session/retained.ts";
import { writeTrajectory } from "../../../../src/harnesses/antigravity/session/write.ts";
import { unsupportedFields } from "../../../../src/harnesses/antigravity/walk/walk.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { atOrUnder, fieldKeys } from "../../../../src/harnesses/contract/walk/paths.ts";
import { UnsupportedFieldsError } from "../../../../src/harnesses/contract/walk/walk.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import { isJsonObject } from "../../../../src/shared/json.ts";
import { buildFixture } from "../../../fixtures/sessions/antigravity/build.ts";
import { derivedOf } from "../../../helpers/contract/derived.ts";
import { expectOnePass } from "../../../helpers/contract/one-pass.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import {
  FIXTURES,
  fixtureDb,
  profileFixture,
  respellings,
  withScratch,
} from "../harness/shared.ts";

// Every case builds the conversation database and writes each edit, so the file runs under the store cap.
setDefaultTimeout(STORE_CAP);

/** The placement every edit is written to. */
const WORKSPACE = "/home/user/project";

/** The hand-written fixture of the shapes the main fixture lacks. */
const SHAPES = join(FIXTURES, "conversation-shapes.json");

/** The first number past 32 bits. */
const PAST_UINT32 = 4294967296;

/** The first number past the safe integers. */
const PAST_SAFE = 2 ** 53;

/** A text that spells a decimal. */
const DECIMAL = /^\d+$/;

/** The fields a time lives in. */
const TIME_KEYS = new Set(["start_time", "end_time"]);

/** A time's second, with any fraction, to put another fraction behind. */
const SECOND = /(\d{2}:\d{2}:\d{2})(\.\d+)?Z$/;

/** Every table of the store, compared row for row after an unchanged write. */
const TABLES = [
  "trajectory_meta",
  "steps",
  "gen_metadata",
  "executor_metadata",
  "parent_references",
  "trajectory_metadata_blob",
  "battle_mode_infos",
];

/** Keys an edit leaves alone: discriminators, identities (an action's name among them), and extensions. */
const FIXED = new Set(["type", "source", "action_id", "extensions"]);

/** Keys a part cannot be without. */
const REQUIRED = new Set(["text", "reasoning"]);

/**
 * The zero name of each enum the store keeps, which the wire drops: a stop reason at its zero refuses on its branch;
 * a model's zero name is free text to the writer (walk.test.ts pins it), refused here only where the header's copy
 * of the model name no longer agrees.
 */
const UNSPECIFIED: Record<string, string> = {
  stop_reason: "STOP_REASON_UNSPECIFIED",
  name: "MODEL_UNSPECIFIED",
};

/** An extension under a namespace verbatim does not write, which every extensible record refuses. */
const OTHER_NAMESPACE: readonly [Path, unknown] = [["extensions", "com.example.other"], { x: 1 }];

/** Fields ATIF allows on a step and the store has no home for, one of each record kind. */
const UNKNOWN_STEP: readonly (readonly [Path, unknown])[] = [
  [["citations"], [{ uri: "https://example.com/" }]],
  [["event_ids"], ["evt-1"]],
  [["agent_name"], "worker"],
  [["metrics", "cost_usd"], 0.5],
  [["metrics", "duration_ms"], 5],
  [["model", "provider"], "example"],
  OTHER_NAMESPACE,
  [["metrics", ...OTHER_NAMESPACE[0]], OTHER_NAMESPACE[1]],
];

/** Fields ATIF allows on an action and the store has no home for. */
const UNKNOWN_ACTION: readonly (readonly [Path, unknown])[] = [
  [["executor"], "client"],
  [["approval"], { decision: "approved", authority: "user" }],
  [["canonical"], { type: "shell_command", shell_command: {} }],
  [["metrics"], { input_tokens: 1 }],
  [["model"], { name: "example-model" }],
  [["uri"], "tool://shell"],
  OTHER_NAMESPACE,
];

/** The header keys the schema requires, so never deleted alone: the agent record and its name. */
const REQUIRED_HEADER = new Set(["agent", "agent.name"]);

/**
 * Every optional key a store-read header carries, and what its deletion alone must do: the start is the header's
 * own and the agent and the environments the writer's, so each survives, the retained record re-rendered only when
 * the start goes; the agent's model is the last model step's again on read back, and a model left with no name
 * goes whole.
 */
const HEADER_DELETIONS: Readonly<Record<string, HeaderOutcome>> = {
  start_time: "rendered",
  "agent.version": "retained",
  "agent.model": "retained",
  "agent.model.name": "refused",
  environments: "retained",
  "environments.0.cwd": "retained",
};

/** What a header rendered from the exemplar retains: no side rows, and no workspace URI past the placement's. */
const RENDERED_RECORD: RetainedRecord = {
  tables: { gen_metadata: [], executor_metadata: [], parent_references: [], battle_mode_infos: [] },
  furtherUris: [],
};

/** Fields ATIF allows on a header and the store has no home for. */
const UNKNOWN_HEADER: readonly (readonly [Path, unknown])[] = [
  [["title"], "A title"],
  [["tags"], ["example"]],
  [["agent", "role"], "lead"],
  [["agent", "model", "provider"], "example"],
  [["environments", 0, "os"], "linux"],
  [["environments", 1], { cwd: "/elsewhere" }],
  OTHER_NAMESPACE,
  [["agent", ...OTHER_NAMESPACE[0]], OTHER_NAMESPACE[1]],
  [["environments", 0, ...OTHER_NAMESPACE[0]], OTHER_NAMESPACE[1]],
];

interface Mutation {
  /** What was done, for the failure message. */
  readonly name: string;

  /** The path within the step a refusal must lie on: one of the two is a prefix of the other. */
  readonly path: Path;

  /** The step after the edit. */
  readonly step: Step;

  /** Refused when the store has no home for the edit; survives when it must read back; else either. */
  readonly outcome?: Outcome;
}

type Outcome = "refused" | "survives";

/** One class of edit: its mutations of a step, run as a test of their own per conversation. */
type MutationClass = (step: Step) => Generator<Mutation>;

/**
 * What a header edit must do: survive with the record the reader retained kept (`retained`) or taken from the
 * exemplar (`rendered`), or be refused on its own branch.
 */
type HeaderOutcome = "retained" | "rendered" | "refused";

/** The record the reader retained on a header: its side tables whole, and the workspace URIs after the first. */
interface RetainedRecord {
  readonly tables: unknown;
  readonly furtherUris: unknown;
}

/** One fixture's header under test: the document it heads, the profile written with, and where the writes go. */
interface HeaderFixture {
  readonly name: string;
  readonly document: SessionDocument;
  readonly header: Trajectory;
  readonly profile: Profile;
  readonly dir: string;
}

/** One edit of a header: what was done, the path it lies on, the header after it, and what the write must do. */
interface HeaderEdit {
  readonly name: string;
  readonly path: Path;
  readonly header: Trajectory;
  readonly outcome: HeaderOutcome;
}

interface Edit {
  readonly value: unknown;
  readonly outcome?: Outcome;
}

type Path = readonly (string | number)[];

// The path library's immutable updates: a value set at a path (each record missing on the way created), and a key
// removed; the input is left alone and the rest shared.
function withAt<T>(value: T, path: Path, leaf: unknown): T {
  return setInUnsafe(value, path, leaf) as T;
}

function withoutKey<T>(value: T, path: Path): T {
  return deleteInUnsafe(value, path) as T;
}

function fixed(path: Path, key: string): boolean {
  return FIXED.has(key) || (key === "name" && path[0] === "actions");
}

function* leaves(value: unknown, path: Path): Generator<Path> {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) yield* leaves(item, [...path, index]);
  } else if (isJsonObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (!fixed(path, key)) yield* leaves(item, [...path, key]);
    }
  } else if (value !== undefined) {
    yield path;
  }
}

function* keys(value: unknown, path: Path): Generator<Path> {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) yield* keys(item, [...path, index]);
  } else if (isJsonObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      const inPart = path.includes("content") || path.includes("output");
      if (fixed(path, key) || (inPart && REQUIRED.has(key))) continue;

      yield [...path, key];
      yield* keys(item, [...path, key]);
    }
  }
}

// The mutations, over the two hand-written fixtures: each leaf set to a value of its kind, every text also to
// the empty text the wire drops, an enum also to its zero name, and a number or a decimal text, whatever its
// field, to the edges the wire has (zero, past 32 bits, past the safe integers, a padded spelling, and the
// canonical spelling, which must survive); a time to ten fraction digits and to a leap
// second, which must refuse, and to a tenth digit of zero and the +00:00 spelling, which must survive; a
// signature to a non-base64 text; each optional key deleted alone; a part appended, the first
// removed, the parts reversed; each action's output removed; and a field of each record kind the store has no
// home for added. A refusal must name a prefix of the mutated path; anything else must read back as given.
// Ten fraction digits and a leap second the store cannot keep, so they must refuse; a tenth digit of zero and
// the +00:00 spelling name the stored instant exactly, so they must survive.
function timeEdits(leaf: string): Edit[] {
  const second = SECOND.exec(leaf);
  if (second === null) return [];

  const whole = leaf.slice(0, second.index + 8);

  return [
    { value: `${whole}.1234567899Z`, outcome: "refused" },
    { value: `${leaf.slice(0, 10)}T23:59:60Z`, outcome: "refused" },
    { value: `${whole}.1234567890Z`, outcome: "survives" },
    { value: `${leaf.slice(0, -1)}+00:00`, outcome: "survives" },
  ];
}

function edits(leaf: unknown, key: string): Edit[] {
  if (typeof leaf === "number")
    return [leaf + 1, 0, PAST_UINT32, PAST_SAFE].map((value) => ({ value }));
  if (typeof leaf === "boolean") return [{ value: !leaf }];
  if (typeof leaf !== "string") return [{ value: leaf }];

  const texts: unknown[] = [`${leaf} (edited)`, ""];
  const held: Edit[] = [];
  if (DECIMAL.test(leaf)) {
    texts.push("0", String(PAST_UINT32), String(PAST_SAFE), `0${leaf}`);
    held.push({ value: String(Number(leaf)), outcome: "survives" });
  }
  if (key === "signature") texts.push("sig-xyz");
  const zero = UNSPECIFIED[key];
  if (zero !== undefined) texts.push(zero);
  if (TIME_KEYS.has(key)) held.push(...timeEdits(leaf));

  return [...texts.map((value) => ({ value })), ...held];
}

// A deletion that would leave a marker without its action is not a document; one leaving a call without its
// marker is, the call then standing after the content.
function keepsReferences(path: Path): boolean {
  const [head] = path;

  return !(head === "actions" && (path.length === 1 || path.length === 2));
}

function fieldOf(path: Path): string {
  return String(path[path.length - 1]);
}

// Every leaf whose field `chosen` admits set to each of its edit values.
// The sets are too many for one test, so the classes cut them at the time fields, a family of their own.
function* setMutations(step: Step, chosen: (field: string) => boolean): Generator<Mutation> {
  for (const path of leaves(step, [])) {
    const field = fieldOf(path);
    if (!chosen(field)) continue;

    for (const { value, outcome } of edits(getInUnsafe(step, path), field)) {
      yield {
        name: `set ${path.join(".")} to ${JSON.stringify(value)}`,
        path,
        step: withAt(step, path, value),
        ...(outcome === undefined ? {} : { outcome }),
      };
    }
  }
}

// Every optional key deleted alone.
function* deletions(step: Step): Generator<Mutation> {
  for (const path of keys(step, [])) {
    if (keepsReferences(path)) {
      yield { name: `delete ${path.join(".")}`, path, step: withoutKey(step, path) };
    }
  }
}

// A part appended, the first part removed, the parts reversed, and each action's output removed.
function* shapeMutations(step: Step): Generator<Mutation> {
  const content = step.content ?? [];
  const appended: ContentPart = { type: "text", text: "appended" };
  yield {
    name: "append text part",
    path: ["content"],
    step: { ...step, content: [...content, appended] },
  };
  if (step.source === "agent") {
    const reasoning: ContentPart = { type: "reasoning", reasoning: { text: "revised analysis" } };
    yield {
      name: "append reasoning part",
      path: ["content"],
      step: { ...step, content: [...content, reasoning] },
    };
  }
  if (content[0] !== undefined && content[0].type !== "action") {
    yield {
      name: "remove first part",
      path: ["content"],
      step: { ...step, content: content.slice(1) },
    };
  }
  if (content.length > 1) {
    yield {
      name: "reverse parts",
      path: ["content"],
      step: { ...step, content: content.toReversed() },
    };
  }
  for (const [index, action] of (step.actions ?? []).entries()) {
    if (action.output === undefined) continue;

    const path: Path = ["actions", index, "output"];
    yield { name: `remove output of ${action.action_id}`, path, step: withoutKey(step, path) };
  }
}

// Each record the step or an action carries set to the empty record, which the wire cannot tell from none; a
// second reasoning part beside a signed one, signed in canonical base64 and in none, since the store holds one
// signature per step.
function* emptiedAndDoubled(step: Step): Generator<Mutation> {
  for (const key of ["error", "model", "metrics", "compaction"] as const) {
    if (step[key] !== undefined) {
      yield { name: `empty ${key}`, path: [key], step: { ...step, [key]: {} } };
    }
  }
  for (const [index, action] of (step.actions ?? []).entries()) {
    for (const key of ["error", "arguments"] as const) {
      if (action[key] === undefined) continue;

      const path: Path = ["actions", index, key];
      yield { name: `empty actions.${index}.${key}`, path, step: withAt(step, path, {}) };
    }
  }
  const content = step.content ?? [];
  const signed = content.findIndex(
    (part) => part.type === "reasoning" && part.reasoning.signature !== undefined,
  );
  if (signed === -1) return;

  for (const signature of ["Yg==", "!!!"]) {
    const second: ContentPart = { type: "reasoning", reasoning: { text: "second", signature } };
    yield {
      name: `second signature ${signature}`,
      path: ["content", signed + 1, "reasoning", "signature"],
      step: { ...step, content: content.toSpliced(signed + 1, 0, second) },
      outcome: "refused",
    };
  }
}

// A field the store has no home for, added to the step, to each action, to each reasoning part, and as a part.
function* unknownMutations(step: Step): Generator<Mutation> {
  const added = (path: Path, value: unknown): Mutation => ({
    name: `add ${path.join(".")}`,
    path,
    step: withAt(step, path, value),
    outcome: "refused",
  });
  for (const [path, value] of UNKNOWN_STEP) yield added(path, value);
  for (const [index] of (step.actions ?? []).entries()) {
    for (const [path, value] of UNKNOWN_ACTION) yield added(["actions", index, ...path], value);
  }
  for (const [index, part] of (step.content ?? []).entries()) {
    if (part.type === "reasoning") yield added(["content", index, "reasoning", "summarized"], true);
    yield added(["content", index, ...OTHER_NAMESPACE[0]], OTHER_NAMESPACE[1]);
  }
  // Calls and a stop reason sit on the model's step alone.
  if (step.source !== "agent") {
    yield added(["stop_reason"], "completed");
    yield added(["actions"], [{ action_id: "call_added", name: "read_file", arguments: {} }]);
  }
  const data: ContentPart = { type: "data", data: { key: "value" } };
  const content = step.content ?? [];
  yield {
    name: "append data part",
    path: ["content", content.length, "type"],
    step: { ...step, content: [...content, data] },
    outcome: "refused",
  };
}

// A time respelled to its own instant is no edit: the writer keeps the retained record, whatever the step's kind.
function respelledTime(step: Step, mutation: Mutation): boolean {
  if (!TIME_KEYS.has(fieldOf(mutation.path))) return false;

  const before = getInUnsafe(step, mutation.path);
  const after = getInUnsafe(mutation.step, mutation.path);

  return (
    typeof before === "string" &&
    typeof after === "string" &&
    compareTimestamps(before, after) === 0
  );
}

// A step of a kind the reader never renders refuses every edit but a respelled time, so every other outcome is a
// refusal.
function unrendered(step: Step): boolean {
  const record = verbatimExtension("step", step)?.record;
  const type =
    isJsonObject(record) && isJsonObject(record.payload) ? record.payload.type : undefined;

  return typeof type === "string" && !(type in KIND_OF_TYPE);
}

function* mutationsOf(step: Step, generate: MutationClass): Generator<Mutation> {
  const refuses = unrendered(step);
  for (const one of generate(step)) {
    yield refuses && !respelledTime(step, one) ? { ...one, outcome: "refused" } : one;
  }
}

function withStep(document: SessionDocument, index: number, step: Step): SessionDocument {
  if (document.trajectory.trajectories[0] === undefined)
    throw new Error("the fixture has no trajectory");

  return withAt(document, ["trajectory", "trajectories", 0, "steps", index], step);
}

function withHeader(document: SessionDocument, header: Trajectory): SessionDocument {
  if (document.trajectory.trajectories[0] === undefined)
    throw new Error("the fixture has no trajectory");

  return withAt(document, ["trajectory", "trajectories", 0, "trajectory"], header);
}

// The value with verbatim's extensions gone, and an extensions record left empty gone with them.
function stripped<T>(value: T): T {
  if (Array.isArray(value)) return value.map(stripped) as T;
  if (!isJsonObject(value)) return value;

  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === "extensions" && isJsonObject(item)) {
      const others = omit(item, [VERBATIM_EXTENSION_NAMESPACE]);
      if (Object.keys(others).length > 0) out.extensions = stripped(others);
    } else {
      out[key] = stripped(item);
    }
  }

  return out as T;
}

/** Every time leaf of a value, by path. */
function* times(value: unknown, path: Path): Generator<readonly [Path, string]> {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) yield* times(item, [...path, index]);
  } else if (isJsonObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (TIME_KEYS.has(key) && typeof item === "string") yield [[...path, key], item];
      else yield* times(item, [...path, key]);
    }
  }
}

/** Every reasoning signature of a step, in part order. */
function signatures(step: Step): (string | undefined)[] {
  return (step.content ?? []).flatMap((part) =>
    part.type === "reasoning" ? [part.reasoning.signature] : [],
  );
}

// Read back as given: the same times to the digit (then the spelling the reader gives takes the original's
// place, so that the whole can be compared as one), and the same everything else, verbatim's extensions aside.
// The reading with each of the given's times respelled as the given spells it where the instants agree, and the
// first time path whose instant disagrees or is no string, if any.
function alignedTimes(
  back: unknown,
  given: unknown,
): { readonly aligned: unknown; readonly off: Path | undefined } {
  let aligned = back;
  for (const [path, text] of times(given, [])) {
    const read = getInUnsafe(back, path);
    if (typeof read !== "string" || compareTimestamps(text, read) !== 0)
      return { aligned, off: path };

    aligned = withAt(aligned, path, text);
  }

  return { aligned, off: undefined };
}

function expectAsGiven(back: unknown, given: unknown, label: string): void {
  const { aligned, off } = alignedTimes(back, given);
  expect(off, `${label}: a time read back at another instant`).toBeUndefined();
  expect(stripped(aligned), label).toEqual(stripped(given));
}

// The agent's model as the reader lifts it: the name of the last model step naming one.
function lastModelName(steps: readonly Step[]): string | undefined {
  return steps.findLast((step) => step.source === "agent" && step.model !== undefined)?.model?.name;
}

// The same step as given: the same times by instant and the same everything else, verbatim's extensions aside.
function sameAsGiven(step: Step, given: Step): boolean {
  const { aligned, off } = alignedTimes(step, given);

  return off === undefined && isDeepStrictEqual(stripped(aligned), stripped(given));
}

// The steps as the store gives them back for a document naming `model` on the agent, judged from the input: a
// model step naming none carries the agent's name where the writer renders it as the model's step (no retained
// record; a planner response kept as read; a tool step read as a step of its own and changed since the fixture,
// which renders anew; a change the placement undoes, its marker deleted, is none), and a tool step or a kind the
// reader never renders, kept as read, names none (GAPS `atif-fields`).
function filledSteps(
  given: readonly Step[],
  fixture: readonly Step[],
  model: string | undefined,
): Step[] {
  return given.map((step) => {
    if (model === undefined || step.source !== "agent" || step.model !== undefined) return step;

    const record = storedRecord(step);
    const original = fixture.find(
      (candidate) => storedRecord(candidate)?.columns.idx === record?.columns.idx,
    );
    const rendered =
      record === undefined ||
      record.payload.type === STEP_TYPE.plannerResponse ||
      (record.payload.type === STEP_TYPE.generic &&
        original !== undefined &&
        !sameAsGiven(markedStep(step), original));

    return rendered ? { ...step, model: { name: model } } : step;
  });
}

// Steps read back as given, each signature by its text first; a model step naming no model reads back with the
// agent's, the store's own where the document names none (`filledSteps`).
function expectReadBackAsGiven(
  back: readonly Step[],
  given: readonly Step[],
  fixture: readonly Step[],
  agentModel: string | undefined,
  label: string,
): void {
  expect(back.length, label).toBe(given.length);
  // A call no part names comes back with its marker after the content (markedStep, the store's own fill).
  const expected = filledSteps(given, fixture, agentModel).map(markedStep);
  for (const [index, original] of given.entries()) {
    const step = back[index] as Step;
    expect(signatures(step), `${label}: signatures of step ${index}`).toEqual(signatures(original));
    expectAsGiven(step, expected[index], `${label}: step ${index}`);
  }
}

/** The typed refusal a write gave; a plain error is a shape the walk let through, and fails here by its text. */
function typedRefusal(error: unknown, label: string): UnsupportedFieldsError {
  if (error instanceof UnsupportedFieldsError) return error;

  throw new Error(`${label}: refused after the walk, not by it: ${String(error)}`);
}

// On one branch: the refusal names the edit, a field under it, or a record above it (a list edited whole may
// come back wrong at one of its items); an edit of an action's `errored` beside its error is answered at the
// error, the field the store has no home for once the call is no longer failed; an edit of the content may be
// answered under the step's actions, since a marker moved out of the calls' order takes its call with it; an edit
// of a step's model may be answered at the agent's model, the header's copy of the last model step's name. Every
// path a refusal names must be, since the fixture carries nothing else the store refuses.
function onBranch(error: UnsupportedFieldsError, edited: Path): boolean {
  const asked = [edited];
  if (edited.at(-1) === "errored") asked.push([...edited.slice(0, -1), "error"]);
  if (edited[2] === "content") asked.push([...edited.slice(0, 2), "actions"]);
  if (edited[2] === "model") asked.push(["agent", "model"]);

  return error.paths
    .map((path) => fieldKeys(path))
    .every((refused) => asked.some((keys) => atOrUnder(refused, keys) || atOrUnder(keys, refused)));
}

function shapesDb(dir: string): string {
  const path = join(dir, "shapes.db");
  buildFixture(SHAPES, path);

  return path;
}

const CONVERSATIONS: readonly (readonly [string, (dir: string) => string])[] = [
  ["fixture", fixtureDb],
  ["shapes", shapesDb],
];

function rows(path: string, table: string): string[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db
      .prepare(`SELECT * FROM ${table}`)
      .all()
      .map((row) =>
        JSON.stringify(row, (_key, value: unknown) =>
          value instanceof Uint8Array ? Buffer.from(value).toString("hex") : value,
        ),
      )
      .sort();
  } finally {
    db.close();
  }
}

function expectRefusedOnBranch(
  error: UnsupportedFieldsError,
  mutation: Mutation,
  edited: Path,
  label: string,
): void {
  expect(onBranch(error, edited), `${label}: ${String(error)}`).toBe(true);
  expect(mutation.outcome, `${label}: refused, though it names what the store keeps`).not.toBe(
    "survives",
  );
}

// The one-pass contract: the refusal is the walk's one pass (no path under another, nothing named on the
// document less what it named), and that document writes and reads back as given.
async function expectReducedWrites(
  document: SessionDocument,
  fixture: readonly Step[],
  error: UnsupportedFieldsError,
  profile: Profile,
  home: string,
  label: string,
): Promise<void> {
  const { paths, reduced } = expectOnePass(unsupportedFields, document.trajectory, label);
  expect([...new Set(paths)].toSorted(), `${label}: the refusal is the walk's one pass`).toEqual(
    [...error.paths].toSorted(),
  );
  const written = await writeTrajectory({ ...document, trajectory: reduced }, profile, {
    home,
    userHome: home,
    workspace: WORKSPACE,
    tree: WORKSPACE,
  }).catch((thrown: unknown) => {
    throw new Error(
      `${label}: the reduced document (less ${error.paths.join(", ")}) was refused: ${String(thrown)}`,
    );
  });
  const back = await readTrajectory(written.paths[0] as string);
  expectReadBackAsGiven(
    back.trajectory.trajectories[0]?.steps ?? [],
    reduced.trajectories[0]?.steps ?? [],
    fixture,
    reduced.trajectories[0]?.trajectory.agent.model?.name,
    `${label}: reduced`,
  );
}

// One edit written under `home`: refused on its own branch, or read back as given; true when refused.
async function attempted(
  document: SessionDocument,
  index: number,
  mutation: Mutation,
  profile: Profile,
  home: string,
  label: string,
): Promise<boolean> {
  const mutated = withStep(document, index, mutation.step);
  const fixture = document.trajectory.trajectories[0]?.steps ?? [];
  const edited: Path = ["steps", index, ...mutation.path];
  let written: { readonly paths: readonly string[] };
  try {
    written = await writeTrajectory(mutated, profile, {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
  } catch (thrown) {
    const error = typedRefusal(thrown, label);
    expectRefusedOnBranch(error, mutation, edited, label);
    await expectReducedWrites(mutated, fixture, error, profile, join(home, "again"), label);

    return true;
  }

  expect(mutation.outcome, `${label}: written, though the store has no home for it`).not.toBe(
    "refused",
  );
  const back = await readTrajectory(written.paths[0] as string);
  expectReadBackAsGiven(
    back.trajectory.trajectories[0]?.steps ?? [],
    mutated.trajectory.trajectories[0]?.steps ?? [],
    fixture,
    mutated.trajectory.trajectories[0]?.trajectory.agent.model?.name,
    label,
  );

  return false;
}

/** The classes of edit, a test each per conversation: one test of every edit outran the store cap. */
const CLASSES: readonly (readonly [string, MutationClass])[] = [
  ["time edits", (step) => setMutations(step, (field) => TIME_KEYS.has(field))],
  ["value edits", (step) => setMutations(step, (field) => !TIME_KEYS.has(field))],
  ["deletions", deletions],
  ["part and output edits", shapeMutations],
  ["emptied records and second signatures", emptiedAndDoubled],
  ["unknown-field additions", unknownMutations],
];

/** Each class of edit over each conversation. */
const STEP_CASES = cartesianProduct(CONVERSATIONS, CLASSES).map(
  ([[name, build], [kind, generate]]) => [name, kind, build, generate] as const,
);

test.each(STEP_CASES)(
  "every %s step's %s, each alone, survive the store or are refused on their own branch",
  async (name, kind, build, generate) => {
    const profile = profileFixture();
    let cases = 0;
    let refusals = 0;
    await withScratch(async (dir) => {
      const document = await readTrajectory(build(dir));
      const steps = document.trajectory.trajectories[0]?.steps ?? [];
      for (const [index, step] of steps.entries()) {
        for (const mutation of mutationsOf(step, generate)) {
          cases += 1;
          const label = `${name} step ${index}: ${mutation.name}`;
          const refused = await attempted(
            document,
            index,
            mutation,
            profile,
            join(dir, `home-${cases}`),
            label,
          );
          if (refused) refusals += 1;
        }
      }
    });

    // Each class yields cases on either conversation, so a generator gone vacuous fails here.
    expect(cases, `${name}: ${kind}`).toBeGreaterThan(5);
    console.log(`differential cases (${name}, ${kind}): ${cases}, refused: ${refusals}`);
  },
);

// The record a header carries under verbatim's namespace, in the two parts the writer keeps only while the header's
// own fields are unchanged: the side tables, and the workspace URIs after the first, which it rewrites.
function retainedRecord(header: Trajectory): RetainedRecord | undefined {
  const record = verbatimExtension("trajectory", header)?.record;
  if (!isJsonObject(record) || !isJsonObject(record.metadata)) return undefined;
  const uris = record.metadata.workspace_uris;

  return { tables: record.tables, furtherUris: Array.isArray(uris) ? uris.slice(1) : [] };
}

// The header's agent is the harness identity with the model of the input's last model step naming one lifted,
// and its environments the placement, both the writer's by its own rule, so a header read back carries the
// writer's values there; every other field comes back as given, times by instant and verbatim's extensions aside,
// and the retained record as the edit's outcome says.
function expectHeaderAsGiven(
  back: Trajectory,
  given: Trajectory,
  model: string | undefined,
  outcome: HeaderOutcome,
  label: string,
): void {
  // The reader gives no status or rollup; the file fills them, so a passing one is not read back.
  const content = omit(given, ["agent", "environments", "status", "final_metrics"]);
  const { agent, environments, ...backContent } = back;
  expect(agent, label).toEqual({
    name: HARNESS_NAME,
    version: STORE_VERSION,
    ...(model === undefined ? {} : { model: { name: model } }),
  });
  expect(environments, label).toEqual([{ cwd: WORKSPACE }]);
  expectAsGiven(backContent, content, label);
  expect(retainedRecord(back), `${label}: the retained record`).toEqual(
    outcome === "retained" ? retainedRecord(given) : RENDERED_RECORD,
  );
}

// One header edit written: refused on its own branch, or read back under the writer's header rule, whichever the
// edit's outcome allows.
async function attemptedHeaderEdit(fixture: HeaderFixture, edit: HeaderEdit): Promise<void> {
  const label = `${fixture.name}: ${edit.name}`;
  let written: { readonly paths: readonly string[] };
  try {
    written = await writeTrajectory(withHeader(fixture.document, edit.header), fixture.profile, {
      home: join(fixture.dir, label),
      userHome: join(fixture.dir, label),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
  } catch (thrown) {
    const error = typedRefusal(thrown, label);
    expect(onBranch(error, edit.path), `${label}: ${String(error)}`).toBe(true);
    expect(edit.outcome, `${label}: refused, though the writer derives or owns it`).toBe("refused");
    await expectReducedWrites(
      withHeader(fixture.document, edit.header),
      fixture.document.trajectory.trajectories[0]?.steps ?? [],
      error,
      fixture.profile,
      join(fixture.dir, `${label} again`),
      label,
    );

    return;
  }

  expect(edit.outcome, `${label}: written, though the store has no home for it`).not.toBe(
    "refused",
  );
  const back = await readTrajectory(written.paths[0] as string);
  const produced = back.trajectory.trajectories[0]?.trajectory;
  if (produced === undefined)
    throw new Error(`${label}: the written conversation has no trajectory`);

  // A header edit leaves the steps as the fixture has them, so the lifted model is the fixture's.
  const model = lastModelName(fixture.document.trajectory.trajectories[0]?.steps ?? []);
  expectHeaderAsGiven(produced, edit.header, model, edit.outcome, label);
}

// Every optional key of the header and of its agent deleted alone, as the step test deletes a step's keys, each to
// the outcome listed for it; a key with none listed fails here, so a header the reader learns to expose is classified.
function* headerDeletions(fixture: HeaderFixture): Generator<HeaderEdit> {
  for (const path of keys(fixture.header, [])) {
    const key = path.join(".");
    if (REQUIRED_HEADER.has(key)) continue;

    const outcome = HEADER_DELETIONS[key];
    if (outcome === undefined) {
      throw new Error(
        `${fixture.name}: trajectory.${key} has no listed outcome; classify its deletion`,
      );
    }

    yield {
      name: `delete trajectory.${key}`,
      path,
      header: withoutKey(fixture.header, path),
      outcome,
    };
  }
}

// The start respelled to its own instant changes nothing the header owns, so the retained record stays.
function* headerRespellings(fixture: HeaderFixture): Generator<HeaderEdit> {
  if (fixture.header.start_time === undefined) return;

  for (const start of respellings(fixture.header.start_time)) {
    yield {
      name: `respell trajectory.start_time as ${start}`,
      path: ["start_time"],
      header: { ...fixture.header, start_time: start },
      outcome: "retained",
    };
  }
}

// A field of the header or its agent the store has no home for, added; the writer refuses each by its path.
function* headerAdditions(fixture: HeaderFixture): Generator<HeaderEdit> {
  for (const [path, value] of UNKNOWN_HEADER) {
    yield {
      name: `add trajectory.${path.join(".")}`,
      path,
      header: withAt(fixture.header, path, value),
      outcome: "refused",
    };
  }
}

// A header field the file derives, added: equal to the derivation it passes and the retained record stays, since
// the header's content is unchanged; with another value it is refused by its path.
function* headerDerivations(fixture: HeaderFixture): Generator<HeaderEdit> {
  const [root] = fixture.document.trajectory.trajectories;
  const derived = derivedOf(fixture.document.trajectory, root?.trajectory_id ?? "");
  const other: Record<string, unknown> = {
    status: derived.status === "cancelled" ? "running" : "cancelled",
    final_metrics: { ...derived.final_metrics, total_steps: 999 },
  };
  for (const key of ["status", "final_metrics"] as const) {
    yield {
      name: `add trajectory.${key} as the file derives it`,
      path: [key],
      header: withAt(fixture.header, [key], derived[key]),
      outcome: "retained",
    };
    yield {
      name: `add trajectory.${key} as the file does not derive it`,
      path: [key],
      header: withAt(fixture.header, [key], other[key]),
      outcome: "refused",
    };
  }
}

// The agent's model, which the reader lifts from the last model step: set to that step's name it passes and the
// retained record stays (the agent is no content of the record); set to another name it is refused by its path,
// since the reader would give the step's name back.
function* headerModels(fixture: HeaderFixture): Generator<HeaderEdit> {
  const last = lastModelName(fixture.document.trajectory.trajectories[0]?.steps ?? []);
  if (last === undefined)
    throw new Error(`${fixture.name}: no model step to lift the agent's model from`);

  yield {
    name: "set trajectory.agent.model to the last model step's name",
    path: ["agent", "model"],
    header: withAt(fixture.header, ["agent", "model"], { name: last }),
    outcome: "retained",
  };
  yield {
    name: "set trajectory.agent.model to another name",
    path: ["agent", "model"],
    header: withAt(fixture.header, ["agent", "model"], { name: "another-model" }),
    outcome: "refused",
  };
}

test.each(CONVERSATIONS)(
  "every optional field of a %s header or its agent deleted alone survives under the writer's header rule or refuses on its branch, as listed, " +
    "a respelled start keeps the retained record, the agent's model follows the last model step's, and a header field the store has no home for is refused",
  async (name, build) => {
    const profile = profileFixture();
    await withScratch(async (dir) => {
      const document = await readTrajectory(build(dir));
      const header = document.trajectory.trajectories[0]?.trajectory;
      if (header === undefined) throw new Error("the fixture has no trajectory");

      const fixture: HeaderFixture = { name, document, header, profile, dir };
      const edits = [
        ...headerDeletions(fixture),
        ...headerRespellings(fixture),
        ...headerAdditions(fixture),
        ...headerDerivations(fixture),
        ...headerModels(fixture),
      ];
      expect(edits.length, name).toBeGreaterThan(10);
      for (const edit of edits) await attemptedHeaderEdit(fixture, edit);
    });
  },
);

test.each(CONVERSATIONS)(
  "an unchanged %s conversation written back has the same rows in every table",
  async (_name, build) => {
    const profile = profileFixture();
    await withScratch(async (dir) => {
      const source = build(dir);
      const document = await readTrajectory(source);
      // Written back where it was: the workspace is the conversation's own.
      const workspace =
        document.trajectory.trajectories[0]?.trajectory.environments?.[0]?.cwd ?? WORKSPACE;
      const written = await writeTrajectory(document, profile, {
        home: dir,
        userHome: dir,
        workspace,
        tree: workspace,
      });
      const target = written.paths[0] as string;

      for (const table of TABLES) {
        expect(rows(target, table), table).toEqual(rows(source, table));
      }
    });
  },
);
