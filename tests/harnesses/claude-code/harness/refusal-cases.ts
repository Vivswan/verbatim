// The case machinery the claude-code refusal suites share: a document edited into one the rows cannot hold as
// given, the fields the refusal must name for it, and the assertion that runs each case (the typed refusal, the
// one-pass contract, and the document less the refused paths writing and reading back as the rule claims), with
// the edits and reasons more than one suite spells.
import { expect } from "bun:test";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { setInUnsafe, updateInUnsafe } from "@thi.ng/paths";
import type {
  Action,
  AtifTrajectory,
  ContentPart,
  Step,
  TrajectoryWithSteps,
} from "../../../../src/atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { unsupportedFields } from "../../../../src/harnesses/claude-code/session/unsupported.ts";
import {
  blockIdentities,
  identityBlocksOf,
} from "../../../../src/harnesses/claude-code/store/parts.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import { UnsupportedFieldsError } from "../../../../src/harnesses/contract/walk.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { edited, withoutNamespace } from "../../census/record-contract.ts";
import { expectOnePass } from "../../contract/one-pass.ts";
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

/** One field a typed refusal names. */
export interface Refusal {
  readonly path: string;
  readonly why: string;
}

/** A document edited into one the rows cannot hold as given, and the fields the refusal must name for it. */
export interface Case {
  readonly name: string;
  /** The document the edit starts from; the full fixture's when absent. */
  readonly document?: () => SessionDocument;
  readonly edit: (document: SessionDocument) => SessionDocument;
  readonly refused: readonly Refusal[];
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

export function outOfShape(fault: string): string {
  return `the retained record is not the shape the reader wrote (${fault})`;
}

export const NOTHING_LEFT = "none of it would stand, so it goes whole";
export const MARK_NOT_CARRIED =
  "the row this step writes carries no such mark back: the reader gives the row's own kind to a system step's text, and none to any other";
export const NOT_A_FIELD = "not a field of the record";
export const DUPLICATE_ROWS =
  "its rows' uuids are rows another record of the file writes, and the store indexes rows by uuid; without the record the step writes fresh rows";
export const RESULT_END =
  "the step's last row is a result at its own end, which the reader gives back as the step's end";
export const FROM_LAST_RESPONSE =
  "the reader gives the agent's model as the last response's, and this record names another, or no response writes one";
export const ONE_ROW_END =
  "the response's one row carries one time, which reads back as its start and its end alike";

// A step's or an action's namespace holds its record alone, so a record refused whole takes the extensions with
// it under the shared fold, which spells the reason under each level; a sidechain's namespace holds its harness
// too, so its record is named as is (recordPath).
export function wholeRecord(owner: string, why: string): Refusal {
  const namespace = JSON.stringify(NS);

  return {
    path: `${owner}.extensions`,
    why: `${NOTHING_LEFT}; [${namespace}].record: ${why}`,
  };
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
export function recordRestoredInPlace(step: Step): boolean {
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

export function recordHolders(step: Step | undefined): string[] {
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
export function resultRecordUuids(step: Step | undefined): Record<string, unknown> {
  return Object.fromEntries(
    (step?.actions ?? []).flatMap((action, index) => {
      const record = action.extensions?.[NS]?.record as JsonObject | undefined;
      if (action.output === undefined || record === undefined) return [];

      return [[`actions[${index}]`, (entriesOf(record)[0]?.row as JsonObject | undefined)?.uuid]];
    }),
  );
}

// A text whose mark the row will not give back loses it, the fold lifting the one key to the extensions map.
export function markGone(part: string): Refusal {
  return {
    path: `${part}.extensions`,
    why: `${NOTHING_LEFT}; [${JSON.stringify(NS)}].injected: ${MARK_NOT_CARRIED}`,
  };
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

/** The typed refusal a write gives, as its fields. */
export async function refusedFields(run: () => Promise<unknown>): Promise<readonly Refusal[]> {
  try {
    await run();
  } catch (error) {
    if (error instanceof UnsupportedFieldsError) return error.fields;
    throw error;
  }

  throw new Error("written, though the rows have no place for a field of it");
}

export function byPath(fields: readonly Refusal[]): Refusal[] {
  return fields.toSorted((a, b) => a.path.localeCompare(b.path));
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
  same,
  back,
}: Case): Promise<void> {
  const given = edit(document());
  const walk = (document: AtifTrajectory) => unsupportedFields(document, WORKSPACE, given.blobs);
  await withScratch(async (home) => {
    const fields = await refusedFields(() =>
      writeUnder(given, profile(), {
        home: join(home, "given"),
        userHome: join(home, "given"),
        workspace: WORKSPACE,
        tree: WORKSPACE,
      }),
    );
    expect(byPath(fields), name).toEqual(byPath(refused));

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
