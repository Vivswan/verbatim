// What the session store has no place for, by path, found over the whole document before a row is built: a key
// no row carries, a record on a step whose row kind has no field for it, a part the Messages API has no block
// for, content on an attachment that renders none or text alone, a header field the store answers from a row of
// its own (the api-request-shape row, the environment attachment, the last response) that the document
// contradicts, a value the rows cannot give back as given (an end no row carries, a false error flag, a list the
// reader cannot tell from none, a number JSON changes), a key the store indexes twice, a retained record out of
// the shape the reader wrote, an extension under a namespace verbatim does not write, and a trajectory record
// that is neither the session nor one of its sidechains. The tables name what the rows do carry; GAPS
// `atif-fields` lists the rest. Every path named is one the CLI can drop, no path is named under a record refused
// whole, and the walk names nothing on the document less what it named. A response left with no model to write,
// and a session left with no step, are no fields to drop: those are the writer's UnwritableDocumentError, thrown
// here before a row is built.

import { isDeepStrictEqual } from "node:util";
import type { Blobs } from "../../../atif/document/blobs.ts";
import { rootTrajectory, UnwritableDocumentError } from "../../../atif/document/model.ts";
import type {
  Action,
  AgentMetadata,
  AtifTrajectory,
  ContentPart,
  EnvironmentDefinition,
  Step,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import { type FieldKey, fieldPath } from "../../../shared/json.ts";
import type { SessionWalk } from "../../contract/harness/harness.ts";
import { documentKeys, rootIndex, trajectoryKeys } from "../../contract/walk/paths.ts";
import {
  knownRecord,
  refuseDerived,
  refuseDocumentRecords,
  refuseEncoding,
  refuseField,
  refuseUnwrittenNamespace,
  refuseWhole,
  type Skip,
  skipNamed,
  UNSPELLED_ID,
  type UnsupportedField,
  unspelledIds,
  type WalkResult,
} from "../../contract/walk/walk.ts";
import {
  ANTHROPIC_PROVIDER,
  type ApiRequestShapeRow,
  type Attachment,
  COMPACT_SUMMARY_KIND,
  HARNESS_NAME,
  NAMESPACE_KEYS,
  type RenderedFragment,
  type StoreRow,
} from "../harness/records.ts";
import type {
  AdmittedCompaction,
  AdmittedContent,
  AdmittedDocument,
  AdmittedResponse,
  AdmittedSidechain,
  AdmittedStep,
  AdmittedTrajectory,
  AdmittedTurn,
} from "../session/admitted.ts";
import { environmentOf, systemInstructionsOf, toolDefinitionOf } from "../session/read.ts";
import {
  blockOfPart,
  contentOfParts,
  fitsFragments,
  fragmentSlots,
  injectedOf,
  responseBlocks,
} from "../store/parts.ts";
import {
  callIdsOf,
  freshNameFault,
  type ResultPlan,
  recordAsListed,
  recordKeys,
  recordOf,
  recordOfTrajectory,
  resultIdsOf,
  resultPlanOf,
  sidechainDestination,
  sideRowsOf,
  type TurnRow,
  tailOf,
  turnRowOf,
} from "../store/retained.ts";
import type { Faults, Walk } from "./identities.ts";
import {
  checkIdentities,
  FileUuids,
  isSidechainOf,
  REFUSED_STEP,
  type Refused,
  reducedOf,
  refusedOf,
  type StepJudgment,
} from "./identities.ts";
import { extrasStand, goneOf, injectedLeft, judgedParts } from "./parts.ts";
import {
  BOUNDARY_FIELDS,
  CARRIED_ANSWER,
  CARRIED_ANSWERS,
  type CarryingRecord,
  DERIVED_STEP,
  EMPTY_LIST,
  ENVIRONMENT_ATTACHMENT,
  ENVIRONMENT_FIELDS,
  FROM_ENVIRONMENT_ROW,
  FROM_FIRST_STEP,
  FROM_LAST_RESPONSE,
  FROM_SHAPE_ROW,
  HARNESS_KEY,
  HARNESS_VALUE,
  KEPT,
  LAYOUT_UNFILLED,
  LIMITS,
  MAIN_META,
  META_LINK,
  META_UNLINKED,
  NO_DESTINATION,
  NO_FIELD,
  NO_MODEL,
  NO_STEP,
  NO_SUCH_CALL,
  NOT_SIDECHAIN,
  ONE_ENVIRONMENT,
  type Out,
  SHAPE_ROW,
  SIDECHAIN_REASON,
  SUBAGENT_REASON,
  SUMMARY_FOLDED,
  TRAILING_DUPLICATE,
  UNDERIVED_STEP,
} from "./reasons.ts";
import { attachmentRowOf, NAMESPACE_WORDS, retainedOfTrajectory, writesNamespace } from "./rows.ts";
import { checkModel, checkStep } from "./steps.ts";

function checkEnvironment(
  out: Out,
  given: EnvironmentDefinition,
  derived: EnvironmentDefinition | undefined,
  at: readonly FieldKey[],
): void {
  knownRecord(out, given, at, { kept: KEPT.environment, noField: NO_FIELD });
  for (const key of ENVIRONMENT_FIELDS) {
    if (given[key] !== undefined && given[key] !== derived?.[key]) {
      refuseField(out, [...at, key], FROM_ENVIRONMENT_ROW);
    }
  }
}

// The model the reader gives the agent: the last response's own, else the trajectory's as given (the writer's
// fallback); none where no response stands; judged only where the trajectory names one.
function readBackModel(trajectory: TrajectoryWithSteps): string | undefined {
  const last = trajectory.steps.findLast((step) => step.source === "agent");

  return last === undefined
    ? undefined
    : (last.model?.name ?? trajectory.trajectory.agent.model?.name);
}

// The reader derives the agent's instructions and tools from the last shape row, the environment from the first
// environment attachment, the agent's model from the last response, and the trajectory's start from its first
// step, so the document may say each as the rows say it, or nothing: absence is accepted and the rows answer on
// read back, by design (GAPS `atif-fields`), since the rows are the store's own.
function checkDerivedHeader(
  out: Out,
  trajectory: TrajectoryWithSteps,
  at: readonly FieldKey[],
  workspace: string,
  planAt: (index: number) => ResultPlan | undefined,
): void {
  const { agent, environments, start_time } = trajectory.trajectory;
  const shape = sideRowsOf(trajectory, planAt).findLast((row) => row.type === SHAPE_ROW) as
    | ApiRequestShapeRow
    | undefined;
  const instructions = shape === undefined ? undefined : systemInstructionsOf(shape);
  if (agent.system_instructions !== undefined && agent.system_instructions !== instructions) {
    refuseField(out, [...at, "agent", "system_instructions"], FROM_SHAPE_ROW);
  }
  const tools = shape?.shape.tools.map(toolDefinitionOf);
  if (agent.tools !== undefined && !isDeepStrictEqual(agent.tools, tools)) {
    refuseField(out, [...at, "agent", "tools"], FROM_SHAPE_ROW);
  }
  if (agent.model?.name !== undefined && agent.model.name !== readBackModel(trajectory)) {
    refuseWhole(out, [...at, "agent", "model"], FROM_LAST_RESPONSE);
  }
  const first = trajectory.steps[0]?.start_time;
  if (start_time !== undefined && first !== undefined && start_time !== first) {
    refuseField(out, [...at, "start_time"], FROM_FIRST_STEP);
  }

  const snapshot = trajectory.steps
    .map((step) => attachmentRowOf(step, recordOf(step))?.attachment as Attachment | undefined)
    .find((attachment) => attachment?.type === ENVIRONMENT_ATTACHMENT)?.snapshot;
  const derived = environmentOf(snapshot, workspace);
  if (environments !== undefined && environments.length === 0) {
    refuseField(out, [...at, "environments"], EMPTY_LIST);
  }
  for (const [index, given] of (environments ?? []).entries()) {
    if (index > 0) {
      refuseField(out, [...at, "environments", index], ONE_ENVIRONMENT);
      continue;
    }

    checkEnvironment(out, given, derived, [...at, "environments", index]);
  }
}

function checkAgent(out: Out, agent: AgentMetadata, at: readonly FieldKey[]): void {
  knownRecord(out, agent, at, { kept: KEPT.agent, noField: NO_FIELD });
  if (agent.model === undefined) return;

  // The reader names the provider on the agent's model alone, so that value passes there; another goes by its path.
  const { provider, ...named } = agent.model;
  checkModel(out, provider === ANTHROPIC_PROVIDER ? named : agent.model, [...at, "model"]);
}

// Whether the writer gives the step's content as a bare string, the one form the reader folds as a summary: of the
// parts the turn rules, the encoding check, and the fold leave, one text part without extras and nothing else.
function writtenAsString(step: Step, at: readonly FieldKey[], walk: Walk): boolean {
  const parts = step.content ?? [];
  const { judged, openers } = judgedParts(step, [...parts.keys()], at, walk, true);
  const left = judged.filter(({ index, stands }) => stands && !openers.includes(index));
  const [only] = left;
  if (left.length !== 1 || only === undefined) return false;

  const part = parts[only.index] as ContentPart;

  const partAt = [...at, "content", only.index];

  return part.type === "text" && !extrasStand(part, partAt, goneOf(only.own, walk));
}

// A harness step carrying a compact summary after a compaction that names none, with only the harness's own rows
// between: the reader folds its row, when that row is a bare string, into that compaction as the summary, so the
// step would not come back as one of its own. `open` is the latest surviving step that is no such row, as the
// reader walks back to it.
function foldedSummary(
  step: Step,
  open: Step | undefined,
  at: readonly FieldKey[],
  walk: Walk,
): boolean {
  return (
    step.source === "system" &&
    step.compaction === undefined &&
    injectedLeft(step) === COMPACT_SUMMARY_KIND &&
    writtenAsString(step, at, walk) &&
    open?.source === "system" &&
    open.compaction !== undefined &&
    open.compaction.summary === undefined
  );
}

// Whether the reader's walk back from a summary row stops at this step: any but a harness row without a boundary.
function stopsSummaryWalk(step: Step): boolean {
  return step.source !== "system" || step.compaction !== undefined;
}

// The harness the namespace names on a header: the plug-in's name and the version its rows say (the shared harness mark rule).
const HARNESS_WORDS = { value: HARNESS_VALUE, key: HARNESS_KEY };

// One step judged: a compact summary a boundary before it folds goes whole, any other step by its rules; the row a
// standing tail names comes back, for the file's open rows (FileUuids.settle).
function judgedStep(
  own: Out,
  step: Step,
  open: Step | undefined,
  stepAt: readonly FieldKey[],
  walk: Walk,
): StepJudgment {
  if (!foldedSummary(step, open, stepAt, walk)) return checkStep(own, step, stepAt, walk);

  refuseField(own, stepAt, SUMMARY_FOLDED);

  return REFUSED_STEP;
}

// A trajectory's fields and steps; a sidechain left with no step has no file the reader takes, so it goes whole
// in place of its steps' paths, as does one no record places whose id names no transcript.
function checkTrajectory(
  out: Out,
  trajectory: TrajectoryWithSteps,
  at: readonly FieldKey[],
  sidechain: boolean,
  walk: Walk,
): void {
  const own: Out = [];
  const header = trajectory.trajectory;
  const kept = sidechain ? [...KEPT.trajectory, ...KEPT.sidechain] : KEPT.trajectory;
  knownRecord(own, header, at, {
    kept,
    noField: NO_FIELD,
    namespace: { written: NAMESPACE_KEYS.trajectory, words: NAMESPACE_WORDS },
    marks: [{ kind: "harness", name: HARNESS_NAME, words: HARNESS_WORDS }],
  });
  const record = retainedOfTrajectory(own, header, at, sidechain, walk);
  // The rows trailing the file are written last under the record, so their uuids are the file's before any step's;
  // one repeating a uuid goes by its path (the first never does, so the list is never emptied).
  for (const index of record === undefined ? [] : walk.uuids.take(record.after)) {
    refuseField(own, [...recordKeys(at), "after", index], TRAILING_DUPLICATE);
  }
  if (!sidechain && record?.meta !== undefined) {
    refuseField(own, [...recordKeys(at), "meta"], MAIN_META);
  }
  // A fresh sidechain's transcript is named by its id, so an id with a fault as a name leaves it no file; a
  // recorded one keeps its recorded name, its rows carrying the id.
  const nameFault =
    sidechain && record === undefined ? freshNameFault(trajectory.trajectory_id) : undefined;
  if (nameFault !== undefined) {
    refuseField(out, at, nameFault === "separator" ? NO_DESTINATION : UNSPELLED_ID);
    return;
  }

  // A reason the sidechain does not name is the reader's to give; another reason has no place.
  const reason = header.parent_reason;
  if (sidechain && reason !== undefined && reason !== SUBAGENT_REASON) {
    refuseField(own, [...at, "parent_reason"], SIDECHAIN_REASON);
  }
  checkAgent(own, header.agent, [...at, "agent"]);
  const stepsGone = walkSteps(own, trajectory, at, walk);
  if (sidechain && stepsGone.size === trajectory.steps.length) {
    refuseField(out, at, NO_STEP);
    return;
  }

  out.push(...own);
}

// The steps in order, each judged and settled by its judgment (the file's state following the writer, FileUuids);
// the paths of the steps refused whole come back.
function walkSteps(
  own: Out,
  trajectory: TrajectoryWithSteps,
  at: readonly FieldKey[],
  walk: Walk,
): Set<string> {
  const stepsGone = new Set<string>();
  let open: Step | undefined;
  for (const [index, step] of trajectory.steps.entries()) {
    const stepAt = [...at, "steps", index];
    const judgment = judgedStep(own, step, open, stepAt, walk);
    walk.uuids.settle(judgment);
    if (judgment.kind === "refused") {
      stepsGone.add(fieldPath(...stepAt));
    } else if (stopsSummaryWalk(step)) {
      open = step;
    }
  }

  return stepsGone;
}

// The meta file is written from the sidechain's parent action, which the reader takes the link back from, so a
// retained meta is judged against the action the sidechain names (GAPS forked-chain, `unlinked-sidechain`).
//   an action named, the meta names it                      -> stands
//   an action named, the meta names another call or none    -> goes whole; the writer names the link's
//   no action, the meta names a call on a branch off the chain -> stands; the meta alone keeps the call
//   no action, the meta names no call                        -> stands as read; the meta is unlinked
//   no action, the meta names a call the file does not hold  -> goes whole; the sidechain writes no meta file
function checkMetaLink(
  out: Out,
  trajectory: TrajectoryWithSteps,
  at: readonly FieldKey[],
  held: number | undefined,
  carried: ReadonlySet<string>,
  gone: Refused["gone"],
): void {
  const recordAt = recordKeys(at);
  const record = gone(recordAt) ? undefined : recordOfTrajectory(trajectory.trajectory);
  if (record?.meta === undefined) return;

  const named = record.meta.toolUseId;
  if (held === undefined) {
    if (named !== undefined && !carried.has(named)) {
      refuseField(out, [...recordAt, "meta"], META_UNLINKED);
    }
    return;
  }

  if (named !== trajectory.trajectory.parent_action_id) {
    refuseField(out, [...recordAt, "meta"], META_LINK);
  }
}

// The calls made on the branches off the chain, which ride on the main trajectory's records as the drops leave them.
function carriedCalls(leftMain: TrajectoryWithSteps | undefined): Set<string> {
  return new Set(leftMain === undefined ? [] : sideRowsOf(leftMain).flatMap(callIdsOf));
}

// A sidechain's meta file names the call that spawned it, and the reader derives the parent step from the step
// holding that call: a parent action the session does not make (never did, or its step went whole) has no file
// to be named in, and the parent step no source; a parent step other than the one holding the call is replaced,
// as is a retained meta naming another call. The sidechain itself stands, written without a meta file; one
// refused whole has no links to judge.
function checkLinks(
  out: Out,
  document: AtifTrajectory,
  main: TrajectoryWithSteps,
  leftMain: TrajectoryWithSteps | undefined,
  holders: ReadonlyMap<string, number>,
  gone: Refused["gone"],
): void {
  const carried = carriedCalls(leftMain);
  for (const [index, trajectory] of document.trajectories.entries()) {
    const at = trajectoryKeys(document, index);
    if (!isSidechainOf(main, trajectory) || gone(at)) continue;

    const { parent_action_id, parent_step_id } = trajectory.trajectory;
    const held = parent_action_id === undefined ? undefined : holders.get(parent_action_id);
    if (parent_action_id !== undefined && held === undefined) {
      refuseField(out, [...at, "parent_action_id"], NO_SUCH_CALL);
    }
    checkMetaLink(out, trajectory, at, held, carried, gone);
    checkParentStep(out, at, parent_step_id, held);
  }
}

// The parent step against the one holding the call: with no such call it has no source, and another step is
// replaced by the reader's.
function checkParentStep(
  out: Out,
  at: readonly FieldKey[],
  parent_step_id: number | undefined,
  held: number | undefined,
): void {
  if (parent_step_id === undefined) return;

  if (held === undefined) {
    refuseField(out, [...at, "parent_step_id"], UNDERIVED_STEP);
  } else if (parent_step_id !== held) {
    refuseField(out, [...at, "parent_step_id"], DERIVED_STEP);
  }
}

/** A row a standing record carries off the chain, with the keys of its place in the document. */
interface CarriedRow {
  readonly row: StoreRow;
  readonly keys: readonly FieldKey[];
}

/** One place a record carries rows at (the rows before an entry, the rows trailing the file): the record's kind and keys, the keys of the step it is under (none for the trajectory's), and the rows there the drops leave. */
interface CarriedPlace {
  readonly kind: CarryingRecord;
  readonly recordAt: readonly FieldKey[];
  readonly stepAt: readonly FieldKey[] | undefined;
  readonly rows: readonly CarriedRow[];
}

// The rows the trajectory's standing records carry, by place, as the drops leave the records (one refused whole,
// or under a list refused whole, is not read, since nothing validated it): the rows before each entry of a step's
// or a call's record, the entries in the order the document lists them (the order a path names, where every
// reader of the rows takes file order), then the rows trailing the file. `named` says whether keys are at or
// under a path the walk already named.
function carriedPlacesOf(
  trajectory: TrajectoryWithSteps,
  at: readonly FieldKey[],
  named: (keys: readonly FieldKey[]) => boolean,
): CarriedPlace[] {
  const places: CarriedPlace[] = [];
  const take = (
    place: Omit<CarriedPlace, "rows">,
    rows: readonly StoreRow[],
    under: readonly FieldKey[],
  ): void => {
    const left = rows.flatMap((row, index) => {
      const keys = [...under, index];

      return named(keys) ? [] : [{ row, keys }];
    });
    if (left.length > 0) places.push({ ...place, rows: left });
  };
  const ofRecord = (
    kind: "step" | "action",
    owner: Step | Action,
    stepAt: readonly FieldKey[],
    recordAt: readonly FieldKey[],
  ): void => {
    const record = named(recordAt) ? undefined : recordAsListed(kind, owner);
    if (record === undefined) return;

    for (const [index, entry] of record.entries.entries()) {
      take({ kind, recordAt, stepAt }, entry.before, [...recordAt, "entries", index, "before"]);
    }
  };
  for (const [index, step] of trajectory.steps.entries()) {
    const stepAt = [...at, "steps", index];
    if (named(stepAt)) continue;

    ofRecord("step", step, stepAt, recordKeys(stepAt));
    for (const [position, action] of (step.actions ?? []).entries()) {
      const actionAt = [...stepAt, "actions", position];
      if (!named(actionAt)) ofRecord("action", action, stepAt, recordKeys(actionAt));
    }
  }
  const trajectoryAt = recordKeys(at);
  const record = named(trajectoryAt) ? undefined : recordOfTrajectory(trajectory.trajectory);
  if (record !== undefined) {
    take({ kind: "trajectory", recordAt: trajectoryAt, stepAt: undefined }, record.after, [
      ...trajectoryAt,
      "after",
    ]);
  }

  return places;
}

// A carried result row answering a call a step makes and, as the drops leave it, leaves unanswered (no output, so
// the step writes no result row for it): the reader reads such a row as the call's result (store/chain.ts pulls
// the first off the chain in), and the harness answers the call with it on resume, so the written file would
// give back a conversation the document does not hold; the row goes by its path, and the call stays unanswered.
// A record is judged over every place it carries rows at: where every row left at one place answers so, the
// record goes whole and nothing is named beneath it, since a record standing with that place emptied is
// unmeasured (CARRIED_ANSWERS says what goes with each kind). A record going whole is a verdict the walk is run again with
// (judged), so every rule that read the record sees it gone on the one pass; the rows by path need no second run,
// since no rule reads a carried row.
function checkCarriedAnswers(
  out: Out,
  verdicts: Map<string, string>,
  trajectory: TrajectoryWithSteps,
  reduced: TrajectoryWithSteps,
  at: readonly FieldKey[],
  named: (keys: readonly FieldKey[]) => boolean,
): void {
  const unanswered = new Set(
    reduced.steps.flatMap((step) =>
      (step.actions ?? []).flatMap((action) =>
        action.output === undefined ? [action.action_id] : [],
      ),
    ),
  );
  const answering = ({ row }: CarriedRow): boolean =>
    resultIdsOf(row).some((id) => unanswered.has(id));
  const byRecord = Map.groupBy(carriedPlacesOf(trajectory, at, named), (place) =>
    fieldPath(...place.recordAt),
  );
  for (const places of byRecord.values()) {
    const [first] = places;
    if (first === undefined) continue;

    if (places.some((place) => place.rows.every(answering))) {
      refuseWhole(out, first.recordAt, CARRIED_ANSWERS[first.kind]);
      verdicts.set(fieldPath(...first.recordAt), CARRIED_ANSWERS[first.kind]);
      continue;
    }

    for (const { keys } of places.flatMap((place) => place.rows.filter(answering))) {
      refuseField(out, keys, CARRIED_ANSWER);
    }
  }
}

// The rows carried off the chain against the calls the steps leave unanswered, judged on the document the step
// walk's drops leave; the records it takes whole come back as verdicts for the walk to run again with (judged).
function checkCarriedAnswersOf(
  out: Out,
  document: AtifTrajectory,
  main: TrajectoryWithSteps,
): Map<string, string> {
  const verdicts = new Map<string, string>();
  const skip: Skip = skipNamed(out, document);
  const named = (keys: readonly FieldKey[]): boolean =>
    skip(documentKeys(document, fieldPath(...keys)));
  const reduced = reducedOf(document, out);
  for (const [index, trajectory] of document.trajectories.entries()) {
    const entry = reduced.get(trajectory);
    if (entry === undefined || (trajectory !== main && !isSidechainOf(main, trajectory))) continue;

    checkCarriedAnswers(out, verdicts, trajectory, entry, trajectoryKeys(document, index), named);
  }

  return verdicts;
}

// What is judged on the document the drops leave, the shared fold applied (an output every part of which went is
// no output): a sidechain's links against the calls the session still makes, and the header fields a row answers
// for against the shape row, the environment attachment, the last response, and the first step still there.
function checkOnWhatIsLeft(
  out: Out,
  document: AtifTrajectory,
  main: TrajectoryWithSteps,
  workspace: string,
  plans: ReadonlyMap<string, ResultPlan>,
): void {
  const { gone } = refusedOf(out);
  const reduced = reducedOf(document, out);
  const leftMain = reduced.get(main);
  const holders = new Map<string, number>();
  for (const [index, step] of (leftMain?.steps ?? []).entries()) {
    for (const action of step.actions ?? []) holders.set(action.action_id, index + 1);
  }
  checkLinks(out, document, main, leftMain, holders, gone);
  for (const [index, trajectory] of document.trajectories.entries()) {
    const entry = reduced.get(trajectory);
    if (entry === undefined || (trajectory !== main && !isSidechainOf(main, trajectory))) continue;

    // The reduced trajectory's k-th step is the k-th step the drops left, whose plan the walk kept by its path.
    const keys = trajectoryKeys(document, index);
    const standing = trajectory.steps.flatMap((_step, at) => {
      const stepAt = [...keys, "steps", at];

      return gone(stepAt) ? [] : [fieldPath(...stepAt)];
    });
    checkDerivedHeader(out, entry, keys, workspace, (at) => plans.get(standing[at] ?? ""));
  }
}

// Every leaf the shared encoding check would name on the document as given, found once up front: the rules
// that judge a count's presence read it, and a retained record holding one goes whole before a leaf is named. An
// unanswered call's record is in it too but never read: it goes whole as unwritten, and the final check names
// nothing under a path already named.
function encodingFaultsOf(document: AtifTrajectory): Faults {
  const scratch: Out = [];
  refuseEncoding(scratch, document, LIMITS);

  return new Map(scratch.map((field) => [field.path, field.why]));
}

// A response row names its model: the step's, else its trajectory's, else the session's, each counted only while
// the drops leave it. A response left with none is no field the CLI can drop but a document the store cannot
// write, so it is the writer's UnwritableDocumentError, before anything is built; so is a session left with no
// step.
function requireModels(out: Out, document: AtifTrajectory, main: TrajectoryWithSteps): void {
  const { gone, recordGone } = refusedOf(out);
  const modelOf = (trajectory: TrajectoryWithSteps, at: readonly FieldKey[]) =>
    gone([...at, "agent", "model"]) ? undefined : trajectory.trajectory.agent.model?.name;
  const mainAt = trajectoryKeys(document, rootIndex(document));
  const session = modelOf(main, mainAt);
  const mainLeft = main.steps.filter((_step, position) => !gone([...mainAt, "steps", position]));
  if (mainLeft.length === 0) {
    throw new UnwritableDocumentError(NO_STEP, {
      harness: HARNESS_NAME,
      path: fieldPath(...mainAt, "steps"),
    });
  }
  for (const [index, trajectory] of document.trajectories.entries()) {
    const at = trajectoryKeys(document, index);
    if (recordGone(index, at)) continue;

    const fallback = modelOf(trajectory, at) ?? session;
    const unnamed = trajectory.steps.findIndex((step, position) => {
      const stepAt = [...at, "steps", position];
      const own = gone([...stepAt, "model"]) ? undefined : step.model?.name;

      return (
        step.source === "agent" && !gone(stepAt) && own === undefined && fallback === undefined
      );
    });
    if (unnamed !== -1) {
      throw new UnwritableDocumentError(NO_MODEL, {
        harness: HARNESS_NAME,
        path: fieldPath(...at, "steps", unnamed),
      });
    }
  }
}

/**
 * Every field of the document the store has no place for, in document order: the session's trajectory, each of
 * its sidechains under `trajectories[k]`, and every other trajectory record whole.
 *
 * @param workspace - the cwd the session claims, which the environment the reader derives stands on
 * @param blobs - the bytes the document's media parts name by digest
 * @throws {UnwritableDocumentError} the root's id is not well formed (the session file is named by its hash), a
 *   response left with no model to write, its own or its trajectory's, or a session left with no step
 */
export function unsupportedFields(
  document: AtifTrajectory,
  workspace: string,
  blobs: Blobs,
): UnsupportedField[] {
  // The session file is named by the root's id hashed (sessionIdOf), so an unspelled one goes before any rule
  // reads it; a sidechain's id is judged at the name it would mint (checkTrajectory).
  unspelledIds(document, HARNESS_NAME);

  return judged(document, workspace, blobs, encodingFaultsOf(document), new Map());
}

// One run of the rules with `verdicts`, the records the carried-answers rule took whole on an earlier run: the
// step walk refuses each where it first reads it, so the rules that read records (a tail's row, an attachment's
// mark, a response's end, the identities, the links, the header) see it gone on the one pass. A run whose
// carried-answers rule finds a record not yet decided starts over with it decided; the verdicts only grow, and a
// record's going never answers a call, so the runs end.
function judged(
  document: AtifTrajectory,
  workspace: string,
  blobs: Blobs,
  faults: Faults,
  verdicts: ReadonlyMap<string, string>,
): UnsupportedField[] {
  const out: Out = [];
  const main = rootTrajectory(document);
  const plans = new Map<string, ResultPlan>();
  for (const [index, trajectory] of document.trajectories.entries()) {
    const at = trajectoryKeys(document, index);
    const walk: Walk = {
      blobs,
      faults,
      uuids: new FileUuids(),
      agentId: trajectory === main ? undefined : trajectory.trajectory_id,
      plans,
      verdicts,
    };
    if (trajectory === main) {
      checkTrajectory(out, trajectory, at, false, walk);
    } else if (isSidechainOf(main, trajectory)) {
      checkTrajectory(out, trajectory, at, true, walk);
    } else {
      refuseField(out, at, NOT_SIDECHAIN);
    }
  }
  refuseDocumentRecords(out, document);
  const found = checkCarriedAnswersOf(out, document, main);
  if ([...found.keys()].some((path) => !verdicts.has(path))) {
    return judged(document, workspace, blobs, faults, new Map([...verdicts, ...found]));
  }
  checkIdentities(out, document, main);
  checkOnWhatIsLeft(out, document, main, workspace, plans);
  refuseUnwrittenNamespace(out, document, writesNamespace);
  refuseEncoding(out, document, LIMITS);
  refuseDerived(out, document);
  requireModels(out, document, main);

  return out;
}

/** One pass of the walk: the fields it names, and the document as admitted (session/admitted.ts), built when the contract's admit settles the pass that named nothing (the readers' pass, session/write.ts admitted). */
export type Admission = WalkResult<AdmittedDocument>;

// A shape the rules refuse, met on the pass that named nothing: the walk's own invariant, never a reader's guard.
function unreachable(what: string, at: readonly FieldKey[], why: string): never {
  throw new Error(
    `the ${HARNESS_NAME} walk admitted ${fieldPath(...at)} and ${what} its rules refuse: ${why}`,
  );
}

// An attachment row's fragments filled with the turn's parts, each in its fragment's form (a bare string's parts
// as a string, a block fragment's as blocks), where the row keeps fragments; the parts fill the layout the rules
// left (checkAttachmentContent).
function admittedFragments(
  row: TurnRow,
  step: Step,
  blobs: Blobs,
  at: readonly FieldKey[],
): readonly AdmittedContent[] | undefined {
  if (row.kind !== "attachment") return undefined;

  const { rendered } = row.entry.row;
  const fragments = Array.isArray(rendered) ? (rendered as RenderedFragment[]) : undefined;
  if (fragments === undefined) return undefined;

  const parts = step.content ?? [];
  if (!fitsFragments(fragments, parts)) unreachable("an attachment's content", at, LAYOUT_UNFILLED);

  const slots = fragmentSlots(fragments);

  return fragments.map((fragment, index) => {
    const own = parts.filter((_part, slot) => slots[slot]?.fragment === index);

    return typeof fragment.content === "string"
      ? contentOfParts(own, [], blobs)
      : own.map((part) => blockOfPart(part, [], blobs));
  });
}

// A turn as its row restores it: the row it maps to (turnRowOf, over its first recorded row), its content, and
// an attachment's fragments filled.
function admittedTurn(step: Step, blobs: Blobs, at: readonly FieldKey[]): AdmittedTurn {
  const record = recordOf(step);
  const row = turnRowOf(step, record?.entries[0], injectedOf(step));

  return {
    kind: "turn",
    step,
    record,
    tail: tailOf(step),
    row,
    content: contentOfParts(step.content ?? [], [], blobs),
    fragments: admittedFragments(row, step, blobs, [...at, "content"]),
  };
}

// A response as its rows write it: the model they name (the step's, else its trajectory's, else the session's,
// requireModels), its blocks, and its result plan with each result group's content.
function admittedResponse(
  step: Step,
  fallback: string | undefined,
  blobs: Blobs,
  at: readonly FieldKey[],
): AdmittedResponse {
  const model = step.model?.name ?? fallback;
  if (model === undefined) unreachable("a response", at, NO_MODEL);

  const plan = resultPlanOf(step);
  const results = plan.results.map((group) => ({
    ...group,
    content: contentOfParts(group.action.output ?? [], [], blobs),
  }));

  return {
    kind: "response",
    step,
    record: recordOf(step),
    model,
    blocks: responseBlocks(step, blobs),
    plan: { ...plan, results },
  };
}

// A compaction as its boundary row writes it: the three fields the store writes on every boundary, and the
// summary where the step carries one.
function admittedCompaction(step: Step, at: readonly FieldKey[]): AdmittedCompaction {
  const { trigger, tokens_before, tokens_after, summary } = step.compaction ?? {};
  if (trigger === undefined || tokens_before === undefined || tokens_after === undefined) {
    unreachable("a boundary", [...at, "compaction"], BOUNDARY_FIELDS);
  }

  return {
    kind: "compaction",
    step,
    trigger,
    tokensBefore: tokens_before,
    tokensAfter: tokens_after,
    summary,
  };
}

// A step by the rows it writes: a response's, a boundary's (the harness's step with a compaction; a person's is
// refused), or a turn row's.
function admittedStep(
  step: Step,
  fallback: string | undefined,
  blobs: Blobs,
  at: readonly FieldKey[],
): AdmittedStep {
  if (step.source === "agent") return admittedResponse(step, fallback, blobs, at);
  if (step.compaction !== undefined) return admittedCompaction(step, at);

  return admittedTurn(step, blobs, at);
}

// A trajectory with its steps admitted, each response naming the trajectory's agent's model where it names none,
// the session's where the trajectory names none either (the writer's fallback).
function admittedTrajectory(
  document: AtifTrajectory,
  entry: TrajectoryWithSteps,
  index: number,
  session: string | undefined,
  blobs: Blobs,
): AdmittedTrajectory {
  const at = trajectoryKeys(document, index);
  const fallback = entry.trajectory.agent.model?.name ?? session;
  const steps = entry.steps.map((step, position) =>
    admittedStep(step, fallback, blobs, [...at, "steps", position]),
  );

  return { entry, steps };
}

// The document on the pass that names nothing: the session's trajectory and its sidechains (every other record
// the rules refused whole), each sidechain with the transcript it writes under the session folder.
function admittedOf(document: AtifTrajectory, blobs: Blobs): AdmittedDocument {
  const main = rootTrajectory(document);
  const session = main.trajectory.agent.model?.name;
  const sidechains = document.trajectories.flatMap((entry, index): AdmittedSidechain[] => {
    if (entry === main) return [];

    const at = trajectoryKeys(document, index);
    if (!isSidechainOf(main, entry)) unreachable("a trajectory", at, NOT_SIDECHAIN);

    const destination = sidechainDestination(entry, recordOfTrajectory(entry.trajectory));
    if (destination === undefined) unreachable("a sidechain", at, NO_DESTINATION);

    return [{ ...admittedTrajectory(document, entry, index, session, blobs), destination }];
  });

  return {
    main: admittedTrajectory(document, main, rootIndex(document), session, blobs),
    sidechains,
  };
}

/**
 * One pass of the store's walk over the document, the workspace the placement names, and its blobs: every field
 * it names (unsupportedFields), and the document as admitted, built once no pass named a field, the one shape the
 * rows and the derivation build from.
 *
 * @throws as `unsupportedFields`
 */
export function admission(document: AtifTrajectory, workspace: string, blobs: Blobs): Admission {
  return {
    fields: unsupportedFields(document, workspace, blobs),
    settle: () => admittedOf(document, blobs),
  };
}

/** The store's walk: this plug-in's rules over the document, its blobs, and the workspace the placement names. */
export const walk: SessionWalk = (document, target) =>
  unsupportedFields(document.trajectory, target.workspace, document.blobs);
