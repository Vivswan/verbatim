// The case machinery the claude-code refusal suites share: a document edited into one the rows cannot hold as
// given, the paths the refusal must name for it, and the assertion that runs each case (the typed refusal, the
// one-pass contract, and the document less the refused paths writing and reading back as the rule claims), with
// the edits more than one suite spells.
import { expect } from "bun:test";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { setInUnsafe, updateInUnsafe } from "@thi.ng/paths";
import { omit } from "es-toolkit";
import { sha256Urn } from "../../../../src/atif/document/blobs.ts";
import type {
  Action,
  AtifTrajectory,
  ContentPart,
  Step,
  TrajectoryWithSteps,
} from "../../../../src/atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import {
  blockIdentities,
  identityBlocksOf,
} from "../../../../src/harnesses/claude-code/store/parts.ts";
import { unsupportedFields } from "../../../../src/harnesses/claude-code/walk/walk.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import {
  fieldKeys,
  fieldPath,
  isFieldPath,
  PATH_PATTERN,
  strictlyUnder,
} from "../../../../src/harnesses/contract/walk/paths.ts";
import { UnsupportedFieldsError } from "../../../../src/harnesses/contract/walk/walk.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { expectOnePass } from "../../../helpers/contract/one-pass.ts";
import { edited, withoutNamespace } from "../../census/record-contract.ts";
import {
  FULL_SESSION,
  profile,
  WORKSPACE,
  withScratch,
  writeChecked,
  writeUnder,
} from "./fixtures.ts";

export const NS = VERBATIM_EXTENSION_NAMESPACE;
/** The version the fixture session's chain rows are stamped with, the rows the reader consults for the version it hands back as the harness's. */
export const FIXTURE_VERSION = "2.1.358";

/** What a write must refuse: the folded paths the typed error names, the raw paths the walk names, and the schema fields the reasons name. */
export interface Refusal {
  /** The folded paths, in the error's order, or as a set where the rule orders them no way. */
  readonly refused: readonly string[] | ReadonlySet<string>;
  readonly walked: readonly string[];
  readonly within?: readonly (readonly [path: string, field: string])[];
}

/** A document edited into one the rows cannot hold as given, and the paths the refusal must name for it. */
export interface Case {
  readonly name: string;
  /** The document the edit starts from; the full fixture's when absent. */
  readonly document?: () => SessionDocument;
  readonly edit: (document: SessionDocument) => SessionDocument;
  readonly refused: readonly string[];
  /** The paths the walk names before the fold lifts them, so a refusal at the wrong level fails even where the folded list agrees. */
  readonly walked: readonly string[];
  /** The schema fields or counts the reasons name beside the lifted paths, each as the refused path and the field's own path: every one a reason spells, none it does not. */
  readonly within?: Refusal["within"];
  /** A step whose read back equals the document less the refused paths, as trajectory and step index. */
  readonly same?: readonly [trajectory: number, step: number];
  /** What else the reduced document reads back as, where the rule claims it. */
  readonly back?: (reduced: AtifTrajectory, back: AtifTrajectory) => void;
}

export type Edit<T> = (value: T) => T;
export type Header = TrajectoryWithSteps["trajectory"];
export type Extended = { readonly extensions?: Readonly<Record<string, JsonObject>> };

export function recordPath(at: string): string {
  return `${at}.extensions["${NS}"].record`;
}

// A step's or an action's namespace holds its record alone, so a record refused whole takes the extensions with
// it under the shared fold; a sidechain's namespace holds its harness too, so its record is named as is
// (recordPath).
export function wholeRecord(owner: string): string {
  return `${owner}.extensions`;
}

// The fixture session the cases edit, by the steps they name: step 7 is a recorded response of a reasoning and a
// text block; step 13 a recorded response of one text block; step 6 a recorded response whose call toolu_001 a
// result row answers; step 8 a user turn; step 4 a rendered attachment; step 14 a compaction; step 15 the harness's
// meta row; the sidechain's step 3 a two-call response.
const FIXTURE_DOCUMENT = await readSession(FULL_SESSION);

export function fixture(): SessionDocument {
  return structuredClone(FIXTURE_DOCUMENT);
}

export function withTrajectory(
  document: SessionDocument,
  index: number,
  change: Edit<TrajectoryWithSteps>,
): SessionDocument {
  return edited(document, ["trajectories", index], change);
}

export function withStep(
  document: SessionDocument,
  index: number,
  change: Edit<Step>,
  trajectory = 0,
): SessionDocument {
  return edited(document, ["trajectories", trajectory, "steps", index], change);
}

export function withHeader(
  document: SessionDocument,
  change: Edit<Header>,
  trajectory = 0,
): SessionDocument {
  return edited(document, ["trajectories", trajectory, "trajectory"], change);
}

export function withAction(step: Step, index: number, change: Edit<Action>): Step {
  return updateInUnsafe(step, ["actions", index], change) as Step;
}

export function withPart(step: Step, index: number, change: Edit<ContentPart>): Step {
  return updateInUnsafe(step, ["content", index], change) as Step;
}

export function stepOf(
  trajectory: AtifTrajectory,
  at: readonly [number, number],
): Step | undefined {
  return trajectory.trajectories[at[0]]?.steps[at[1]];
}

// The step and the calls of it that carry a retained record, so a record the reduced document keeps is seen to
// come back and none is lost in silence.
export function entriesOf(record: JsonObject): JsonObject[] {
  return record.entries as JsonObject[];
}

/** The uuids of a step's retained rows, in entry order. */
export function rowUuids(step: Step | undefined): unknown[] {
  return step === undefined
    ? []
    : entriesOf(recordOf(step)).map((entry) => (entry.row as JsonObject).uuid);
}

// Whether the writer restores a step's record in place: a record the step kept, holding as many rows as the step
// has blocks, each of the block's identity in order (a response), or one row (a person's or the harness's turn).
function recordRestoredInPlace(step: Step): boolean {
  if (step.extensions?.[NS] === undefined || recordOf(step).entries === undefined) return false;

  const entries = entriesOf(recordOf(step));
  if (step.source !== "agent") return entries.length === 1;

  const recorded = entries.map((entry) => {
    const message = ((entry.row as JsonObject).message ?? {}) as JsonObject;
    const [block] = Array.isArray(message.content) ? (message.content as JsonObject[]) : [];

    return block ?? { type: "" };
  });
  const live = identityBlocksOf(step.content ?? []);

  return isDeepStrictEqual(blockIdentities(live), blockIdentities(recorded as never));
}

function recordHolders(step: Step | undefined): string[] {
  const holders = [
    ["step", step] as const,
    ...(step?.actions ?? []).map((action, index) => [`actions[${index}]`, action] as const),
  ];

  return holders.flatMap(([name, owner]) =>
    owner?.extensions?.[NS]?.record === undefined ? [] : [name],
  );
}

// The row uuid each answered call's retained record holds, by call: a record restored keeps its uuid, a fresh
// row mints one.
function resultRecordUuids(step: Step | undefined): Record<string, unknown> {
  return Object.fromEntries(
    (step?.actions ?? []).flatMap((action, index) => {
      const record = action.extensions?.[NS]?.record as JsonObject | undefined;
      if (action.output === undefined || record === undefined) return [];

      return [[`actions[${index}]`, (entriesOf(record)[0]?.row as JsonObject | undefined)?.uuid]];
    }),
  );
}

// A text whose mark the row will not give back loses it, the fold lifting the one key to the extensions map.
// A part's namespace holds its mark alone, so a mark refused takes the extensions with it under the shared fold.
export function markGone(part: string): string {
  return `${part}.extensions`;
}

// The step as given with the fields the rows fill where it names none, taken from the read: a response's end and
// a call's end, which GAPS lists as the store's own on read back.
export function withOwn(given: Step | undefined, back: Step | undefined): Step | undefined {
  if (given === undefined || back === undefined) return given;

  const actions = given.actions?.map((action) => {
    const read = back.actions?.find((candidate) => candidate.action_id === action.action_id);

    return action.end_time === undefined && read?.end_time !== undefined
      ? { ...action, end_time: read.end_time }
      : action;
  });

  return {
    ...given,
    ...(given.end_time === undefined && back.end_time !== undefined
      ? { end_time: back.end_time }
      : {}),
    ...(actions === undefined ? {} : { actions }),
  };
}

export function recordOf(owner: Extended): JsonObject {
  const record = owner.extensions?.[NS]?.record;
  if (record === undefined) throw new Error("the fixture carries a record here");

  return record as JsonObject;
}

export function withRecord<T extends Extended>(owner: T, record: unknown): T {
  return setInUnsafe(owner, ["extensions", NS, "record"], record) as T;
}

export function withEntry(record: JsonObject, change: Edit<JsonObject>, index = 0): JsonObject {
  return updateInUnsafe(record, ["entries", index], change) as JsonObject;
}

export function withRow(record: JsonObject, change: Edit<JsonObject>, index = 0): JsonObject {
  return withEntry(record, (entry) => ({ ...entry, row: change(entry.row as JsonObject) }), index);
}

// The typed refusal a write gives.
async function refusal(run: () => Promise<unknown>): Promise<UnsupportedFieldsError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof UnsupportedFieldsError) return error;
    throw error;
  }

  throw new Error("written, though the rows have no place for a field of it");
}

/** The paths the walk names on `document`, before the write folds them. */
export function walkPaths(document: SessionDocument): string[] {
  return unsupportedFields(document.trajectory, WORKSPACE, document.blobs).map(
    (field) => field.path,
  );
}

// A path a reason names before a colon, at its start or after `;` or `(`: the grammar's own shape, whole, so a
// quoted key keeps its slash or colon and a field is compared as itself, never as a prefix or a child of another;
// the grammar's reader decides each candidate.
const NAMED_PATH = new RegExp(`(?:^|[;(]\\s*)(${PATH_PATTERN.source}):`, "g");

function pathsNamedIn(why: string): string[] {
  return [...why.matchAll(NAMED_PATH)].map((match) => match[1] ?? "").filter(isFieldPath);
}

// The paths the fold lifted into `path`: every walked path strictly under it, spelled from `path` down as
// fieldPath spells a path (a dot child bare, a quoted key or an index in brackets), the way the reason names each.
function liftedInto(path: string, walked: readonly string[]): string[] {
  const owner = fieldKeys(path);

  return walked
    .map((raw) => fieldKeys(raw))
    .filter((keys) => strictlyUnder(keys, owner))
    .map((keys) => fieldPath(...keys.slice(owner.length)));
}

/**
 * `write` refuses `given` as `expected` says: the typed error's paths, the walk's raw paths on `given` before the
 * fold, and the pairs of refused path and spelled path every reason names, whole (the lifted paths from the refused
 * path down, and the schema fields `within` names, on no other owner), so a refusal at the wrong level, at a parent
 * or a child, or on a neighbouring field fails, as does a field declared on a path the error does not name.
 */
export async function expectRefusal(
  name: string,
  given: SessionDocument,
  write: () => Promise<unknown>,
  { refused, walked, within = [] }: Refusal,
): Promise<UnsupportedFieldsError> {
  const thrown = await refusal(write);
  if (refused instanceof Set) {
    expect(new Set(thrown.paths), name).toEqual(new Set(refused));
  } else {
    expect(thrown.paths, name).toEqual([...refused]);
  }
  expect(walkPaths(given).toSorted(), `${name}: the walk`).toEqual(walked.toSorted());
  const named = thrown.fields.flatMap((field) =>
    pathsNamedIn(field.why).map((spelled) => [field.path, spelled] as const),
  );
  const expected = [
    ...[...refused].flatMap((path) =>
      liftedInto(path, walked).map((lifted) => [path, lifted] as const),
    ),
    ...within,
  ];
  expect(named.toSorted(), `${name}: the paths the reasons name`).toEqual(expected.toSorted());

  return thrown;
}

// The trajectories the session folder reads back as, by id, in any order.
export function expectIds(
  ids: readonly string[],
): (reduced: AtifTrajectory, back: AtifTrajectory) => void {
  return (_reduced, back) => {
    expect(back.trajectories.map((trajectory) => trajectory.trajectory_id).toSorted()).toEqual(
      [...ids].toSorted(),
    );
  };
}

export async function expectRefused({
  name,
  document = fixture,
  edit,
  refused,
  walked,
  within,
  same,
  back,
}: Case): Promise<void> {
  const given = edit(document());
  const walk = (document: AtifTrajectory) => unsupportedFields(document, WORKSPACE, given.blobs);
  await withScratch(async (home) => {
    await expectRefusal(
      name,
      given,
      () =>
        writeUnder(given, profile(), {
          home: join(home, "given"),
          userHome: join(home, "given"),
          workspace: WORKSPACE,
          tree: WORKSPACE,
        }),
      // A table's case holds its refused paths as a set: the rule names them, not their order.
      { refused: new Set(refused), walked, within },
    );

    const { reduced } = expectOnePass(walk, given.trajectory, name);
    const written = await writeChecked({ ...given, trajectory: reduced }, profile(), {
      home: join(home, "reduced"),
      userHome: join(home, "reduced"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const read = (await readSession(written.paths[0] ?? "")).trajectory;
    if (same !== undefined) {
      expect(withoutNamespace(stepOf(read, same), ["steps", 0]), name).toEqual(
        withoutNamespace(withOwn(stepOf(reduced, same), stepOf(read, same)), ["steps", 0]),
      );
      expect(recordHolders(stepOf(read, same)), `${name}: retained records on read back`).toEqual(
        expect.arrayContaining(recordHolders(stepOf(reduced, same))),
      );
      const retained = resultRecordUuids(stepOf(reduced, same));
      expect(
        Object.fromEntries(
          Object.entries(resultRecordUuids(stepOf(read, same))).filter(
            ([call]) => call in retained,
          ),
        ),
        `${name}: retained result records restored, not re-minted`,
      ).toEqual(retained);
      // A step whose record stands with the blocks it recorded keeps its rows' uuids on read back.
      const kept = stepOf(reduced, same);
      if (kept !== undefined && recordRestoredInPlace(kept)) {
        expect(
          rowUuids(stepOf(read, same)),
          `${name}: retained step rows restored, not re-minted`,
        ).toEqual(rowUuids(kept));
      }
    }
    back?.(reduced, read);
  });
}

export const AUDIO: ContentPart = {
  type: "audio",
  source: { uri: "https://example.com/a.wav", media_type: "audio/wav" },
};

export function tailPath(step: number): string {
  return `steps[${step}].extensions[${JSON.stringify(NS)}].tail`;
}

export const BYTES = new TextEncoder().encode("five!");

export const DIGEST = sha256Urn(BYTES);

// The step after the split compaction stands as a row of its own: as many steps read back as reduced, and the
// compaction still names no summary.
export function expectOwnRow(
  kind: string,
): (reduced: AtifTrajectory, back: AtifTrajectory) => void {
  return (reduced, back) => {
    const text = stepOf(back, [0, 15])?.content?.[0];
    const mark = (text?.extensions?.[NS] as { injected?: { kind?: unknown } } | undefined)
      ?.injected;
    expect([
      back.trajectories[0]?.steps.length,
      stepOf(back, [0, 14])?.compaction?.summary,
      mark,
    ]).toEqual([reduced.trajectories[0]?.steps.length, undefined, { kind }]);
  };
}

// Step 14 as a compaction naming no summary, then the steps `between` gives, then the summary the harness would
// write as a step of its own; the meta step keeps its place after them unless `between` moved it.
export function withSplitSummary(
  document: SessionDocument,
  between: (main: TrajectoryWithSteps) => Step[],
): SessionDocument {
  return withTrajectory(document, 0, (main) => {
    const step = main.steps[14] as Step;
    const compaction = step.compaction === undefined ? {} : omit(step.compaction, ["summary"]);
    const summary = {
      ...omit(withoutNamespace(step, ["steps", 0]), ["compaction"]),
      content: [
        {
          type: "text",
          text: "what was said so far",
          extensions: { [NS]: { injected: { kind: "compact_summary" } } },
        },
      ],
    } as unknown as Step;
    const middle = between(main);
    const rest = main.steps.slice(15).filter((later) => !middle.includes(later));

    return {
      ...main,
      steps: [
        ...main.steps.slice(0, 14),
        { ...withoutNamespace(step, ["steps", 0]), compaction } as Step,
        ...middle,
        summary,
        ...rest,
      ],
    };
  });
}

export function withArguments(document: SessionDocument, more: JsonObject): SessionDocument {
  return withStep(document, 6, (step) =>
    withAction(step, 0, (action) => ({ ...action, arguments: { ...action.arguments, ...more } })),
  );
}
