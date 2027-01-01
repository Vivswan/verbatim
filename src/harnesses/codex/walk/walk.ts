// What the rollout has no place for, by path, found over the whole document before a line is built: a key no line
// kind carries, a record on a step whose kind has no line for it, a part with no Codex item, an image with no
// bytes, an extension under a namespace verbatim does not write, a trajectory record past the thread's own, the
// shapes the file cannot tell apart (two responses with nothing between them, a mirror that contradicts the base
// step, a message whose role and text would read back as the other side's, an empty list or record the file
// spells like absence, a time no line of the step carries), a key the file indexes that two records would write
// alike, a retained record not of the shape the reader wrote (extension.schema.json), and a value JSON cannot
// spell as given. The tables name what the rollout does carry, so a field ATIF gains is refused until a line is
// found for it; GAPS `atif-fields` lists the rest. Every path named is one the CLI can drop, and no path is named
// under a record refused whole, so a document stripped of what one refusal named is never refused again.

import { isDeepStrictEqual } from "node:util";
import { frequencies } from "@thi.ng/transducers";
import type { Blobs } from "../../../atif/document/blobs.ts";
import { modelOf, rootTrajectory, UnwritableDocumentError } from "../../../atif/document/model.ts";
import {
  type Action,
  type AgentMetadata,
  type AtifTrajectory,
  type ContentPart,
  type EnvironmentDefinition,
  type ExtensionRecord,
  type Step,
  type TrajectoryWithSteps,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../atif/document/records.ts";
import { instantOf } from "../../../atif/document/util.ts";
import { compact } from "../../../request/util.ts";
import { type FieldKey, fieldKeys, isJsonObject, type JsonObject } from "../../../shared/json.ts";
import type { SessionWalk } from "../../contract/harness/harness.ts";
import { atOrUnder, rootIndex, strictlyUnder, trajectoryKeys } from "../../contract/walk/paths.ts";
import {
  allRefused,
  knownRecord,
  refuseDerived,
  refuseDocumentRecords,
  refuseEncoding,
  refuseField,
  refuseReadBack,
  refuseUnwrittenNamespace,
  refuseWhole,
  type UnsupportedField,
  unspelledIds,
  type WalkResult,
  withoutFolded,
  withoutRecord,
} from "../../contract/walk/walk.ts";
import { type TurnEnd, turnEndOf } from "../harness/end-state.ts";
import type {
  ActionExtension,
  CompactionExtension,
  StepExtension,
  TrajectoryExtension,
} from "../harness/records.ts";
import { ENCODING, HARNESS_NAME, PAGINATED, type TokenUsageLine } from "../harness/records.ts";
import { keptItemsOf, withoutRecordKey } from "../session/assignments.ts";
import { keptSummaryOf } from "../store/items.ts";
import {
  type AdmittedStep,
  attachedUsageLines,
  type ItemPart,
  inputTexts,
  isTurnContextLine,
  type MessagePart,
  type Plan,
  type PlannedLine,
  planLines,
  projected,
  startCandidates,
  type TimeSource,
  trajectoryStart,
  writesTurnContext,
} from "../store/plan.ts";
import { recordFault } from "../store/record-schema.ts";
import {
  absolutized,
  compareRollouts,
  EARLIEST_RESUMED_START_MS,
  extensionOf,
  idWrittenFromAction,
  isKeptRecord,
  isSpelled,
  type KeptName,
  keptNameFate,
  keptSegments,
  laterHeaderOrdinals,
  rolloutStamp,
  spelledId,
  threadIdOf,
  uuidSpelled,
} from "../store/util.ts";
import {
  AGENT_MODEL_ONLY,
  ALL_REFUSED,
  BARE_ITEM_PLACE,
  BASE_BY_TEXT,
  BASE_FROM_TRAJECTORY,
  CWD_ABSOLUTIZED,
  CWD_FROM_TARGET,
  DUPLICATE_ITEM_ID,
  DUPLICATE_RESPONSE_ID,
  EMPTY_ENVIRONMENTS,
  EMPTY_PROVIDER,
  END_EVENT_ONLY,
  type IdCensus,
  KEPT,
  KEPT_NAME_REASONS,
  META_PROVIDER,
  MIRROR,
  MISMARKED,
  NAME_NOT_NEWEST,
  NAME_NOT_UNIQUE,
  NO_FIELD,
  NO_TURN_LINE,
  NOTHING_LEFT,
  ONE_ENVIRONMENT,
  ONE_THREAD,
  type Out,
  RECORD_FAULT,
  REMOVED_TURN,
  type Read,
  SHELL_FROM_WORLD,
  SOURCE_BY_TEXT,
  type StepWalk,
  TELLS_APART,
  TOKEN_USAGE_RECORD,
  UNNAMEABLE_START,
  UNRESUMABLE_START,
  UNSPELLED,
  USAGE_ATTACHES,
  USAGE_BEFORE_TURN,
} from "./reasons.ts";
import {
  admitAssignments,
  admittedStep,
  apart,
  bareBesideContent,
  baseByText,
  basePartOf,
  checkLineTimes,
  checkpointWhole,
  checkStep,
  checkStopReason,
  derivable,
  dropShiftedRecords,
  heldStep,
  holderKey,
  injectedKindOf,
  lineEnds,
  marked,
  markGivenBack,
  readBackSource,
  writtenBaseText,
} from "./steps.ts";

// The agent's model: whole when nothing in it has a field; its name by its path when the document writes no line
// that names it (the turn contexts carry the name, session_meta the provider); its provider by its path when it is
// empty; its keys outside the table. A name or provider the encoding would not give back is the leaf walk's, at
// its path.
function checkAgentModel(
  out: Out,
  agent: AgentMetadata,
  at: readonly FieldKey[],
  modelLine: boolean,
): void {
  if (agent.model === undefined) return;

  if (allRefused(agent.model, KEPT.agentModel)) {
    refuseField(out, [...at, "model"], ALL_REFUSED);
    return;
  }
  const { name, provider } = agent.model;
  if (!modelLine && name !== undefined) refuseField(out, [...at, "model", "name"], NO_TURN_LINE);
  if (provider === "") refuseField(out, [...at, "model", "provider"], EMPTY_PROVIDER);

  knownRecord(out, agent.model, [...at, "model"], {
    kept: KEPT.agentModel,
    noField: AGENT_MODEL_ONLY,
  });
}

// The base developer step is the one source of the base instructions: the first base part the drops leave, as
// the writer finds it on the reduced document; the agent's system_instructions mirror it on read, and a mirror
// that says otherwise has no place beside it. With no base part left, the mirror is the source and stands.
function checkMirror(
  out: Out,
  root: TrajectoryWithSteps,
  survivors: readonly ContentPart[],
  at: readonly FieldKey[],
): void {
  const part = basePartOf(survivors);
  const declared = root.trajectory.agent.system_instructions;
  if (part?.type === "text" && declared !== undefined && part.text !== declared) {
    refuseField(out, [...at, "agent", "system_instructions"], MIRROR);
  }
}

// Why a start cannot be the thread's: the file's name cannot spell it, or Codex's resume cannot read it back.
function startRefusal(start: string): string | undefined {
  const instant = instantOf(start);
  if (instant === undefined || rolloutStamp(start) === undefined) return UNNAMEABLE_START;

  return instant < EARLIEST_RESUMED_START_MS ? UNRESUMABLE_START : undefined;
}

/** The first step the drops leave: its position on the document, and the candidates for its first line's time as the writer lays it (plan.ts `startCandidates`). */
interface FirstStep {
  readonly position: number;
  readonly candidates: readonly TimeSource[];
}

// The thread's start is the trajectory's, else the first surviving step's first line's time, which the writer
// takes from the first candidate that stands (`first`: a call's own time, the step's start, an end alone, a kept
// line's own, then the write instant): the file is named by its UTC day and clock, and Codex reads it back on
// resume; a trajectory's start that fails either goes by its path, and every candidate before the one that
// stands goes by the field it came from, so one pass names them all.
function checkStart(
  out: Out,
  root: TrajectoryWithSteps,
  at: readonly FieldKey[],
  first: FirstStep | undefined,
): void {
  const own = root.trajectory.start_time;
  const ownRefusal = own === undefined ? undefined : startRefusal(own);
  if (ownRefusal !== undefined) refuseField(out, [...at, "start_time"], ownRefusal);
  if ((own !== undefined && ownRefusal === undefined) || first === undefined) return;

  const given = root.steps[first.position];
  for (const { time, from } of first.candidates) {
    // A kept line's own timestamp stands: the record walk refused a record with a line Codex could not have
    // stamped (steps.ts, RECORD_LINE_UNSTAMPED); the write instant always does.
    if (from.kind === "kept" || from.kind === "now") return;

    const refusal = startRefusal(time);
    if (refusal === undefined) return;

    // The action at its place on the document as given: the candidates come from the step the drops leave.
    const field: FieldKey[] =
      from.kind === "step"
        ? [from.field]
        : [
            "actions",
            (given?.actions ?? []).findIndex((action) => action.action_id === from.action_id),
            from.field,
          ];
    refuseField(out, [...at, "steps", first.position, ...field], refusal);
  }
}

/** The root's kept rollout record, when the document has one the reader wrote, with its lineage's names as admitted: the ancestors' kept names, and the leaf's where kept and not refused. */
interface KeptRollout {
  readonly index: number;
  readonly data: TrajectoryExtension;
  readonly ancestors: readonly KeptName[];
  readonly leaf: KeptName | undefined;
}

/** One segment's retained name as admitted: kept as the writer keeps it, or refused for the reason given. */
type AdmittedName =
  | { readonly kind: "kept"; readonly name: KeptName }
  | { readonly kind: "refused"; readonly fault: string };

// One segment's retained name admitted beside the names before it: kept as the writer keeps it, after the file
// before it (Codex resumes the thread at its newest name), and under a rollout id none before it carries; else
// why not. The caller decides what the fault takes: an ancestor's the record whole, the leaf's its own path.
function admitName(
  file: string,
  id: string,
  recordedId: string,
  before: readonly KeptName[],
): AdmittedName {
  const fate = keptNameFate(file, id, recordedId, before.length);
  if (fate.kind !== "kept") return { kind: "refused", fault: KEPT_NAME_REASONS[fate.kind] };

  const previous = before.at(-1);
  if (previous !== undefined && compareRollouts(previous, fate) >= 0) {
    return { kind: "refused", fault: NAME_NOT_NEWEST };
  }
  if (before.some((name) => name.rolloutId === fate.rolloutId)) {
    return { kind: "refused", fault: NAME_NOT_UNIQUE };
  }

  return { kind: "kept", name: fate };
}

// The kept names of a lineage's ancestors, oldest first; the first at fault names the record's fault, since an
// ancestor's name is required of it.
function ancestorNames(
  data: TrajectoryExtension,
  id: string,
): { readonly names: KeptName[]; readonly fault?: string } {
  const names: KeptName[] = [];
  for (const [k, ancestor] of (data.rollout.ancestors ?? []).entries()) {
    const admitted = admitName(ancestor.file, id, data.rollout.meta.payload.id, names);
    if (admitted.kind === "refused") {
      return { names, fault: `ancestors[${k}].file: ${admitted.fault}` };
    }

    names.push(admitted.name);
  }

  return { names };
}

// Why a kept lineage is none the reader wrote: the oldest header naming a history base, a later one naming none
// (the reader gives every later segment one and the first none), a header of the lineage not paginated (the one
// mode Codex follows a base under), a header's ordinal not after the one before it, or an ancestor's name at
// fault (`fault`); the record then goes whole.
function lineageFault(data: TrajectoryExtension, fault: string | undefined): string | undefined {
  const segments = keptSegments(data);
  const missing = segments.findIndex(
    (segment, k) => (segment.header.payload.history_base === undefined) !== (k === 0),
  );
  if (missing !== -1) {
    return missing === 0
      ? "its oldest header names a history_base, where the lineage starts"
      : `header ${missing} of ${segments.length} names no history_base, where every header after the first continues the one before it`;
  }
  if (segments.length === 1) return undefined;

  // A lineage's headers are all the thread's: a fork's base belongs to another thread, which the reader does not
  // follow (checkBase), so a record naming one is none it wrote.
  const thread = uuidSpelled(data.rollout.meta.payload.id) ?? data.rollout.meta.payload.id;
  const foreign = segments.findIndex(
    (segment) => (uuidSpelled(segment.header.payload.id) ?? segment.header.payload.id) !== thread,
  );
  if (foreign !== -1) {
    return `header ${foreign} of ${segments.length} belongs to thread ${segments[foreign]?.header.payload.id}, not ${thread}: a fork's base, which the reader does not follow`;
  }
  const legacy = segments.findIndex((segment) => segment.header.payload.history_mode !== PAGINATED);
  if (legacy !== -1) {
    return `a lineage's headers are all ${JSON.stringify(PAGINATED)}, the one mode Codex follows a history_base under, and header ${legacy} of ${segments.length} is not`;
  }
  // Each successor's header takes the first ordinal its predecessor does not keep (ordinal.rs), so the headers'
  // ordinals climb with the segments; the plan places lines by ordinal and would swap the files' metadata otherwise.
  const behind = segments.findIndex(
    (segment, k) => k > 0 && segment.header.ordinal <= (segments[k - 1]?.header.ordinal ?? 0),
  );
  if (behind !== -1) {
    const ordinals = `${segments[behind - 1]?.header.ordinal} then ${segments[behind]?.header.ordinal}`;

    return `headers ${behind - 1} and ${behind} of ${segments.length} are at ordinals ${ordinals}, where a successor's header takes the first ordinal its predecessor does not keep`;
  }

  return fault;
}

// The rollout record the writer reads: one the reader wrote (extension.schema.json, the lineage as the reader
// gives it), else the record goes whole and the writer renders afresh; a retained leaf name the writer does not
// keep (GAPS `rollout-file`), or one out of its lineage's order or carrying an ancestor's rollout id, goes by its
// path, and a fresh name follows from the start, or from the header's time behind a lineage. The names resolved
// here are the writer's, carried out through the admission.
function checkKeptRecord(out: Out, document: AtifTrajectory, id: string): KeptRollout | undefined {
  const index = document.extensions.findIndex((record) => isKeptRecord(record, id));
  const record: ExtensionRecord | undefined = document.extensions[index];
  if (record === undefined) return undefined;

  const at: FieldKey[] = ["extensions", index];
  const data = record.extension.data as unknown as TrajectoryExtension;
  const shape = recordFault("trajectory", record.extension.data);
  const ancestors = shape === undefined ? ancestorNames(data, threadIdOf(id)) : { names: [] };
  const fault = shape ?? lineageFault(data, ancestors.fault);
  if (fault !== undefined) {
    refuseField(out, at, `${RECORD_FAULT} (${fault})`);
    return undefined;
  }

  const { file, meta } = data.rollout;
  const leaf =
    file === undefined
      ? undefined
      : admitName(file, threadIdOf(id), meta.payload.id, ancestors.names);
  if (leaf?.kind === "refused") {
    refuseField(out, [...at, "extension", "data", "rollout", "file"], leaf.fault);
  }

  return {
    index,
    data,
    ancestors: ancestors.names,
    leaf: leaf?.kind === "kept" ? leaf.name : undefined,
  };
}

/** One header of the kept lineage with its path: the ancestors' first, then the leaf's, as keptSegments orders them. */
interface KeptHeader {
  readonly payload: TrajectoryExtension["rollout"]["meta"]["payload"];
  readonly path: FieldKey[];
}

// Every header of the kept lineage paired with its own path in one projection: the writer settles each header's
// provider and base instructions from the trajectory, so a field it drops goes from each by that path.
function keptHeaders(rollout: KeptRollout): KeptHeader[] {
  const base = ["extensions", rollout.index, "extension", "data", "rollout"];
  const segments = keptSegments(rollout.data);

  return segments.map((segment, k) => ({
    payload: segment.header.payload,
    path:
      k === segments.length - 1
        ? [...base, "meta", "payload"]
        : [...base, "ancestors", k, "meta", "payload"],
  }));
}

// The base instructions the file carries are the trajectory's: the first base part the drops leave, else the
// mirror; with neither, the writer drops the kept record's, so they go by their path.
function checkKeptBase(
  out: Out,
  rollout: KeptRollout | undefined,
  root: TrajectoryWithSteps,
  walked: readonly StepWalk[],
): void {
  if (rollout === undefined) return;

  const headers = keptHeaders(rollout).filter(
    (header) => header.payload.base_instructions !== undefined,
  );
  if (headers.length === 0) return;

  // The mirror as checkHeader leaves it: one JSON would spell otherwise is gone.
  const part = basePartOf(basePartsOf(walked));
  const mirror = root.trajectory.agent.system_instructions;
  if (part?.type === "text" || (mirror !== undefined && isSpelled(mirror))) return;

  for (const header of headers) {
    refuseField(out, [...header.path, "base_instructions"], BASE_FROM_TRAJECTORY);
  }
}

// The provider the file carries is the agent's model's: with none there once the drops are made, the writer
// drops the kept record's, from every header of the lineage, so each goes by its path (a kept settings event keeps
// one, the launcher's name, which its snapshot requires).
function checkKeptProvider(
  out: Out,
  rollout: KeptRollout | undefined,
  root: TrajectoryWithSteps,
  at: readonly FieldKey[],
): void {
  if (rollout === undefined) return;

  const named = namedKeys(out);
  const gone = underNamed([...at, "agent", "model", "provider"], named);
  if (!gone && root.trajectory.agent.model?.provider !== undefined) return;

  for (const header of keptHeaders(rollout)) {
    if (header.payload.model_provider !== undefined) {
      refuseField(out, [...header.path, "model_provider"], META_PROVIDER);
    }
  }
}

/** A kept context usage line as the plan places it. */
type ContextUsage = Extract<PlannedLine, { kind: "context" }> & { readonly line: TokenUsageLine };

// The kept context usage line right before the plan's line at `index`, context lines between; none where an item,
// a usage line of a step, a turn context or a compaction stands first.
function contextUsageBefore(
  lines: readonly PlannedLine[],
  index: number,
): ContextUsage | undefined {
  for (let at = index - 1; at >= 0; at -= 1) {
    const line = lines[at];
    if (line?.kind !== "context") return undefined;
    if (line.line.type === TOKEN_USAGE_RECORD) return line as ContextUsage;
  }

  return undefined;
}

// The given index of the kept context usage line the compaction planned at `index` gives its ids: the record
// right before the `compacted` line naming its response, with a turn context after the line (world lines
// between), as Codex writes a post-turn compaction's record (GAPS `compaction-usage`); none otherwise.
function recordTurnedBy(body: PlannedBody, index: number): number | undefined {
  const { lines } = body.plan;
  const line = lines[index];
  if (line?.kind !== "compacted") return undefined;

  const usage = contextUsageBefore(lines, index);
  const opened = lines
    .slice(index + 1)
    .find((later) => !(later.kind === "context" && later.line.type === "world_state"));
  if (usage === undefined || opened === undefined || !isTurnContextLine(opened)) return undefined;

  const compacted = extensionOf<CompactionExtension>(body.steps[line.step] as Step)?.compacted;
  const id = compacted?.payload.compaction_response_id;
  if (!spelledId(id) || usage.line.payload.response_id !== id) return undefined;

  return body.lines[usage.index] ?? usage.index;
}

function turnedByCompaction(body: PlannedBody): Set<number> {
  const turned = new Set<number>();
  for (const index of body.plan.lines.keys()) {
    const record = recordTurnedBy(body, index);
    if (record !== undefined) turned.add(record);
  }

  return turned;
}

// A usage record carries the ids of the turn active at its place: a kept context usage line that no turn context
// precedes in the plan (the empty turns gone) goes by its path, unless a compaction's own turn context gives it
// its ids (turnedByCompaction). A kept step's own usage record always has one: a turn opens before a counted
// step outside every turn, and a step whose first kept line the lines before it passed is placed after it (the
// plan's displacement).
function checkUsageBeforeTurn(out: Out, rollout: KeptRollout | undefined, body: PlannedBody): void {
  if (rollout === undefined) return;

  const named = namedKeys(out);
  const byCompaction = turnedByCompaction(body);
  let turned = false;
  for (const line of body.plan.lines) {
    turned ||= isTurnContextLine(line);
    if (turned || line.kind !== "context" || line.line.type !== "token_usage_record") continue;

    const j = body.lines[line.index] ?? line.index;
    if (byCompaction.has(j)) continue;

    const at = ["extensions", rollout.index, "extension", "data", "rollout", "lines", j];
    if (!underNamed(at, named)) refuseField(out, at, USAGE_BEFORE_TURN);
  }
}

// A kept turn context no item follows goes with the empty turn (the plan's), save the one a compaction wrote
// after its line, which stays: the line goes by its own path, every key of it with it.
function checkRemovedLines(out: Out, rollout: KeptRollout | undefined, body: PlannedBody): void {
  if (rollout === undefined) return;

  const placed = new Set(
    body.plan.lines.flatMap((line) =>
      line.kind === "context" ? [body.lines[line.index] ?? line.index] : [],
    ),
  );
  const named = namedKeys(out);
  for (const [j, line] of rollout.data.rollout.lines.entries()) {
    const at = ["extensions", rollout.index, "extension", "data", "rollout", "lines", j];
    if (placed.has(j) || underNamed(at, named) || line.type !== "turn_context") continue;

    refuseField(out, at, REMOVED_TURN);
  }
}

// The keys the rollout indexes, each written once: a kept item's id (a response_item line's), and a response's
// id (a usage record's, a compaction's, the two one key where the compaction names the record before it). A
// second holder of one, in document order, goes by its path: an item then goes id-less, a response takes a minted
// id as a fresh one does, a compaction's record renders afresh, a kept usage line of the rollout record goes.

function underNamed(keys: readonly FieldKey[], named: readonly (readonly FieldKey[])[]): boolean {
  return named.some((prefix) => atOrUnder(keys, prefix));
}

function namedKeys(out: Out): FieldKey[][] {
  return out.map((field) => fieldKeys(field.path));
}

/** The ids seen so far, by what the rollout indexes them for, and the step (by position) whose own claim each response id is. */
interface Seen {
  readonly items: Set<string>;
  readonly responses: Set<string>;
  readonly holders: Map<string, number>;
  readonly pairedLines: Set<number>;
  readonly named: readonly (readonly FieldKey[])[];
}

/** The usage record the plan writes right before a kept compaction, carrying its response id: a step's (by position) or a kept context line's (by given index). */
type UsageBefore =
  | { readonly kind: "step"; readonly position: number }
  | { readonly kind: "context"; readonly line: number };

/** A usage record the plan writes, under the id the written file gives it. */
interface UsageWritten {
  readonly record: UsageBefore;
  readonly id: unknown;
}

// The usage record a planned line writes: a step's under its metrics' response id (by kept position), a kept
// context line's as read (by given index); none for any other line.
function usageWritten(
  body: PlannedBody,
  kept: readonly number[],
  line: PlannedLine,
): UsageWritten | undefined {
  if (line.kind === "usage") {
    const position = kept[line.step] as number;

    return { record: { kind: "step", position }, id: body.steps[line.step]?.metrics?.response_id };
  }
  if (line.kind !== "context" || line.line.type !== TOKEN_USAGE_RECORD) return undefined;

  const given = body.lines[line.index] ?? line.index;

  return { record: { kind: "context", line: given }, id: line.line.payload.response_id };
}

// Codex writes a compaction's own usage record right before the `compacted` line naming its response (GAPS
// `compaction-usage`), so the two are one response and one record pairs once. The pair is read off the plan, the
// written order, since a moved summary reply reads back where the plan put it.
function usageBeforeCompactions(
  body: PlannedBody,
  kept: readonly number[],
): Map<number, UsageBefore> {
  const before = new Map<number, UsageBefore>();
  let last: UsageWritten | undefined;
  for (const line of body.plan.lines) {
    if (line.kind === "item" || isTurnContextLine(line)) last = undefined;
    last = usageWritten(body, kept, line) ?? last;
    if (line.kind !== "compacted") continue;

    const compacted = extensionOf<CompactionExtension>(body.steps[line.step] as Step)?.compacted;
    if (spelledId(last?.id) && compacted?.payload.compaction_response_id === last.id) {
      before.set(kept[line.step] as number, last.record);
    }
    last = undefined;
  }

  return before;
}

// Whether the usage record before a compaction still holds the compaction's id as the check reaches it: a step's
// as its own claim (a later duplicate's record is written under a minted id), a context line's as one no step
// claimed. Standing, the compaction claims no response id of its own; with a context line it holds the id for
// the pair from there on (a later response naming it is the duplicate), the line's own claim being that one.
function pairStands(seen: Seen, before: UsageBefore | undefined, id: unknown): boolean {
  if (before === undefined || !spelledId(id)) return false;
  if (before.kind === "context") return !seen.responses.has(id);

  return seen.holders.get(id) === before.position;
}

// Register a key's holder: the second holder of one id goes by its path, unless a refusal already names it.
// True when the holder's claim registered.
function once(
  out: Out,
  seen: Seen,
  id: unknown,
  keys: FieldKey[],
  set: Set<string>,
  why: string,
): boolean {
  return allOnce(out, seen, [[id, set, why]], keys);
}

// The kept call items whose written id the census settled (IdCensus): one an edited action writes, and one
// another retained holder carries first in document order; the step rules take their calls whole, so the id check
// here passes them over, and every other kept item claims its own id.
function settledByCensus(step: Step, position: number, ids: IdCensus): ReadonlySet<number> {
  const items = rawKeptItems(step);
  const edited = editedIds(step, items);
  const settled = new Set(edited.keys());
  for (const [k, item] of items.entries()) {
    if (item === undefined || !idWrittenFromAction(item) || typeof item.id !== "string") continue;
    if ((ids.retained.get(item.id) ?? 0) > 1 && ids.first.get(item.id) !== holderKey(position, k)) {
      settled.add(k);
    }
  }

  return settled;
}

// The ids one step holds: its kept items' (less those the census settled, settledByCensus), its outputs', its
// response's, its compaction's and its summary's.
function checkStepIds(
  out: Out,
  seen: Seen,
  step: Step,
  stepAt: readonly FieldKey[],
  read: Read,
  usageBefore: UsageBefore | undefined,
): void {
  const ownKeys = [...stepAt, "extensions", VERBATIM_EXTENSION_NAMESPACE];
  const settled = settledByCensus(step, read.position, read.ids);
  for (const [k, item] of keptItemsOf(step).entries()) {
    if (settled.has(k)) continue;

    once(
      out,
      seen,
      item.item.id,
      [...ownKeys, "items", k, "item", "id"],
      seen.items,
      DUPLICATE_ITEM_ID,
    );
  }
  for (const [j, action] of (step.actions ?? []).entries()) {
    const output = extensionOf<ActionExtension>(action)?.output;
    const keys = [...stepAt, "actions", j, "extensions", VERBATIM_EXTENSION_NAMESPACE, "output"];
    once(out, seen, output?.item.id, [...keys, "item", "id"], seen.items, DUPLICATE_ITEM_ID);
  }
  const response = [...stepAt, "metrics", "response_id"];
  const responseId = step.metrics?.response_id;
  const claimed = once(out, seen, responseId, response, seen.responses, DUPLICATE_RESPONSE_ID);
  if (claimed && spelledId(responseId)) seen.holders.set(responseId, read.position);
  const compacted = extensionOf<StepExtension | CompactionExtension>(step);
  if (compacted !== undefined && "compacted" in compacted) {
    // A kept compaction claims two ids at once: its response id, unless the usage record before it holds it
    // (pairStands), and the id of a summary the builder keeps (keptSummaryOf), since one a kept item carries
    // would put two items under one id in the rebuilt history. Either taken, the compaction goes whole and is
    // built afresh with ids of its own, claiming neither.
    const { payload } = compacted.compacted;
    const own = payload.compaction_response_id;
    const paired = pairStands(seen, usageBefore, own);
    const claims: readonly (readonly [unknown, Set<string>, string])[] = [
      [paired ? undefined : own, seen.responses, DUPLICATE_RESPONSE_ID],
      [keptSummaryOf(step)?.id, seen.items, DUPLICATE_ITEM_ID],
    ];
    const registered = allOnce(out, seen, claims, ownKeys);
    if (registered && paired && usageBefore?.kind === "context") {
      seen.responses.add(own);
      seen.pairedLines.add(usageBefore.line);
    }
  }
}

// Register one holder's ids together: the first taken refuses the holder whole and registers none of them.
// True when the holder's claims registered.
function allOnce(
  out: Out,
  seen: Seen,
  claims: readonly (readonly [id: unknown, set: Set<string>, why: string])[],
  keys: FieldKey[],
): boolean {
  if (underNamed(keys, seen.named)) return false;

  const spelled = claims.filter((claim): claim is readonly [string, Set<string>, string] =>
    spelledId(claim[0]),
  );
  const taken = spelled.find(([id, set]) => set.has(id));
  if (taken !== undefined) {
    refuseWhole(out, keys, taken[2]);
    return false;
  }
  for (const [id, set] of spelled) set.add(id);

  return true;
}

function checkUniqueIds(
  out: Out,
  walked: readonly StepWalk[],
  at: readonly FieldKey[],
  kept: readonly number[],
  rollout: KeptRollout | undefined,
  usageBefore: ReadonlyMap<number, UsageBefore>,
): void {
  const seen: Seen = {
    items: new Set(),
    responses: new Set(),
    holders: new Map(),
    pairedLines: new Set(),
    named: namedKeys(out),
  };
  for (const position of kept) {
    const entry = walked[position] as StepWalk;
    const stepAt = [...at, "steps", position];
    checkStepIds(out, seen, entry.step, stepAt, entry.read, usageBefore.get(position));
  }
  if (rollout === undefined) return;

  for (const [j, line] of rollout.data.rollout.lines.entries()) {
    if (line.type !== TOKEN_USAGE_RECORD || seen.pairedLines.has(j)) continue;

    const keys: FieldKey[] = [
      "extensions",
      rollout.index,
      "extension",
      "data",
      "rollout",
      "lines",
      j,
    ];
    once(out, seen, line.payload.response_id, keys, seen.responses, DUPLICATE_RESPONSE_ID);
  }
}

// The thread's one environment is the workspace the rollout is written for (the cwd it resumes under, as the
// deserialize absolutizes it): the document may say it, or nothing. A cwd spelled otherwise than it reads back,
// another cwd, a second environment, an empty list, a shell (the stored world state's, no field) and a key no line
// has go by their paths.
function checkEnvironments(
  out: Out,
  environments: readonly EnvironmentDefinition[] | undefined,
  at: readonly FieldKey[],
  workspace: string,
): void {
  if (environments === undefined) return;
  if (environments.length === 0) refuseField(out, [...at, "environments"], EMPTY_ENVIRONMENTS);
  const claimed = absolutized(workspace);
  for (const [index, given] of environments.entries()) {
    const own = [...at, "environments", index];
    if (index > 0) {
      refuseField(out, own, ONE_ENVIRONMENT);
      continue;
    }

    const { shell, ...rest } = given;
    knownRecord(out, rest, own, { kept: KEPT.environment, noField: NO_FIELD });
    if (shell !== undefined) refuseField(out, [...own, "shell"], SHELL_FROM_WORLD);
    if (given.cwd === undefined) continue;
    const spelled = absolutized(given.cwd);
    if (spelled !== claimed) refuseField(out, [...own, "cwd"], CWD_FROM_TARGET);
    else if (given.cwd !== spelled) refuseReadBack(out, [...own, "cwd"], spelled, CWD_ABSOLUTIZED);
  }
}

function checkHeader(
  out: Out,
  root: TrajectoryWithSteps,
  at: readonly FieldKey[],
  workspace: string,
): void {
  knownRecord(out, root.trajectory, at, { kept: KEPT.trajectory, noField: NO_FIELD });
  checkEnvironments(out, root.trajectory.environments, at, workspace);
  if (root.trajectory.error !== undefined) {
    knownRecord(out, root.trajectory.error, [...at, "error"], {
      kept: KEPT.error,
      noField: NO_FIELD,
    });
  }
  knownRecord(out, root.trajectory.agent, [...at, "agent"], {
    kept: KEPT.agent,
    noField: NO_FIELD,
  });
  if (!isSpelled(root.trajectory.agent.system_instructions)) {
    refuseField(out, [...at, "agent", "system_instructions"], `the text ${UNSPELLED}`);
  }
}

/**
 * The model every turn context and usage record names: the trajectory's, else the last step's. No field of the
 * document names its absence, so a document that writes one of those lines without one is refused by this plain
 * error, before anything is built.
 *
 * @throws {UnwritableDocumentError} neither the trajectory nor a step names a model
 */
function requiredModel(document: AtifTrajectory): string {
  const model = modelOf(document);
  if (model === undefined) {
    throw new UnwritableDocumentError(
      "the rollout names a model on every turn context and usage record, and neither a step nor the trajectory names one a line of this document carries; name one on agent.model, on the step, or on a person's step before the response",
      { harness: HARNESS_NAME, path: "agent.model" },
    );
  }

  return model;
}

/** What the writer and the derivation build from, settled by the contract's admit on the pass that names no field (session/write.ts admitted). */
interface Admitted {
  /** The model every turn context and usage record names; none when the document writes neither line. */
  readonly model: string | undefined;

  /** The root's steps in order, each with its parts and calls as the rules typed them. */
  readonly steps: readonly AdmittedStep[];
}

/** One pass of the walk: every field it refuses, what the walk settled on this pass whatever it refused, and the rest behind `settle`. */
export interface Admission extends WalkResult<Admitted> {
  /** The kept name of each segment of the kept lineage, oldest first, as the writer keeps it; none for a segment whose name is absent or refused, and none at all without a kept record. */
  readonly names: readonly (KeptName | undefined)[];

  /** The base instructions the written session_meta carries: the first standing base part's text, else the mirror; a mirror that disagrees with the part is refused (MIRROR), so the writer and the derivation read one text. */
  readonly baseText: string | undefined;
}

/** The document as admitted for the writer and the derivation: the model and steps settled, with the kept names and the base text of the pass. */
export type AdmittedRollout = Admitted & Pick<Admission, "names" | "baseText">;

// A standing step as the writer takes it: its parts and its calls as the rules admitted them, in place of the
// parts and actions as given.
function admittedOf(entry: StepWalk): AdmittedStep {
  const { survivors, admitted } = entry;
  const { content, actions, ...rest } = entry.step;

  return {
    ...rest,
    ...(content === undefined ? {} : { content: survivors.map((survivor) => survivor.part) }),
    ...(actions === undefined ? {} : { actions: admitted }),
  };
}

// The steps as walked: a compaction with no summary it can write goes whole; every other step is read with its
// records held, then held to its own rules.
// The kept items of a step's record as given, before any record is held to its shape: an entry that is no kept
// item reads as none at its place, so the census counts what it can read and refuses nothing.
function rawKeptItems(step: Step): readonly (JsonObject | undefined)[] {
  const record = extensionOf<{ readonly items?: unknown }>(step);
  const items = Array.isArray(record?.items) ? record.items : [];

  return items.map((kept: unknown) =>
    isJsonObject(kept) && isJsonObject(kept.item) ? kept.item : undefined,
  );
}

// The id a kept compaction's summary entry carries, read as given (keptSummaryOf reads a held record).
function rawSummaryId(step: Step): unknown {
  const record = extensionOf<{ readonly compacted?: { readonly payload?: unknown } }>(step);
  const payload = record?.compacted?.payload;
  const history = isJsonObject(payload) ? payload.replacement_history : undefined;
  const last = Array.isArray(history) ? history.at(-1) : undefined;

  return isJsonObject(last) ? last.id : undefined;
}

// The id of the output item an action's record keeps, read as given.
function rawOutputId(action: Action): unknown {
  const record = extensionOf<{ readonly output?: unknown }>(action);
  const output = record?.output;
  const item = isJsonObject(output) ? output.item : undefined;

  return isJsonObject(item) ? item.id : undefined;
}

// The kept call items of a step whose written id is an action's the reader did not read (idWrittenFromAction,
// the action id edited), by item index, with the id each writes.
function editedIds(step: Step, items: readonly (JsonObject | undefined)[]): Map<number, string> {
  const edited = new Map<number, string>();
  for (const action of step.actions ?? []) {
    const index = extensionOf<{ readonly item?: unknown }>(action)?.item;
    const item = typeof index === "number" ? items[index] : undefined;
    if (item !== undefined && idWrittenFromAction(item) && action.action_id !== item.id) {
      edited.set(index as number, action.action_id);
    }
  }

  return edited;
}

/** One retained holder of an id in document order: the id and the holder's key (`<step>:<item>`, a word for the rest). */
interface RetainedId {
  readonly id: string;
  readonly holder: string;
}

// The ids the document's holders carry as given, each with its holder key, in document order: a kept item's
// (less one an edited action writes over), a compaction summary's, an output's.
function retainedIds(root: TrajectoryWithSteps): RetainedId[] {
  return root.steps.flatMap((step, position) => {
    const items = rawKeptItems(step);
    const edited = editedIds(step, items);
    const own = items.flatMap((item, k) =>
      edited.has(k) ? [] : [{ id: item?.id, holder: holderKey(position, k) }],
    );
    const rest = [
      { id: rawSummaryId(step), holder: `${position}:summary` },
      ...(step.actions ?? []).map((action, j) => ({
        id: rawOutputId(action),
        holder: `${position}:output:${j}`,
      })),
    ];

    return [...own, ...rest].flatMap(({ id, holder }) => (spelledId(id) ? [{ id, holder }] : []));
  });
}

// The item ids the document writes (IdCensus), counted once before any step is judged: how many holders carry
// each id as given and which carries it first, and how many actions write each id the reader did not read.
function idCensusOf(root: TrajectoryWithSteps): IdCensus {
  const retained = retainedIds(root);
  const first = new Map<string, string>();
  for (const { id, holder } of retained) {
    if (!first.has(id)) first.set(id, holder);
  }
  const edited = root.steps.flatMap((step) => [...editedIds(step, rawKeptItems(step)).values()]);

  return {
    retained: frequencies(retained.map(({ id }) => id)),
    first,
    edited: frequencies(edited),
  };
}

function walkSteps(root: TrajectoryWithSteps, at: readonly FieldKey[], blobs: Blobs): StepWalk[] {
  const ids = idCensusOf(root);

  return root.steps.map((given, position) => {
    const stepAt = [...at, "steps", position];
    const held: Out = [];
    const whole = checkpointWhole(given);
    const bare = {
      position,
      step: given,
      held,
      rules: [],
      survivors: [],
      admitted: [],
      byText: [],
      mismarked: [],
    };
    if (whole !== undefined) {
      return { ...bare, read: { step: given, faults: new Map(), position, blobs, ids }, whole };
    }

    const read: Read = { ...heldStep(held, given, stepAt), position, blobs, ids };
    const rules: Out = [];

    return { ...bare, read, step: read.step, rules, ...checkStep(rules, read, stepAt) };
  });
}

// The injected marks the reader would not give back (markGivenBack), by the content index of their parts.
function mismarkedParts(
  step: Step,
  left: readonly (readonly [ItemPart<Action, MessagePart>, number])[],
  text: string | undefined,
): number[] {
  const inputs = inputTexts({ ...step, content: left.map(([part]) => part) });

  return left.flatMap(([part, index]) =>
    injectedKindOf(part) !== undefined && !markGivenBack(step, part, text, inputs) ? [index] : [],
  );
}

/** The marked base parts whose mark the reader derives (derivable), of the standing steps, in step order: the base parts the writer can write as the base. */
function basePartsOf(entries: readonly StepWalk[]): ContentPart[] {
  return entries.flatMap((entry) => {
    if (entry.whole !== undefined) return [];

    const parts = entry.survivors.map((survivor) => survivor.part);
    const inputs = inputTexts({ ...entry.step, content: parts });

    return parts.filter((part) => marked(part) && derivable(entry.step, part, inputs));
  });
}

/** The parts a step keeps under a base text: its survivors less those that would read back as the base part, each part whose mark the reader would not give back (mismarkedParts) as the drop of the mark leaves it. */
function keptUnder(
  entry: StepWalk,
  text: string | undefined,
): {
  readonly byText: number[];
  readonly mismarked: number[];
  readonly kept: ItemPart<Action, MessagePart>[];
} {
  // The plan binds a text to a kept element by its content and its place, never by identity, so a drop may
  // re-pair the parts left: the parts that read back as the base part are taken until none is left, and the
  // marks are judged on what stands then, which is what the writer renders.
  const byText: number[] = [];
  let left: (readonly [ItemPart<Action, MessagePart>, number])[] = entry.survivors.map(
    (survivor) => [survivor.part, survivor.index] as const,
  );
  for (;;) {
    const more = baseByText(entry.step, left, text);
    if (more.length === 0) break;

    byText.push(...more);
    left = left.filter(([, index]) => !more.includes(index));
  }
  const mismarked = mismarkedParts(entry.step, left, text);
  const kept = left.map(([part, index]) =>
    mismarked.includes(index) ? withoutRecordKey(part, "injected") : part,
  );

  return { byText, mismarked, kept };
}

// Whether a step's role and the text left (its parts that would read back as the base part under `text` gone)
// would read back as the other side's; those parts and the marks the writer cannot write are noted on the step
// (for admitSteps) when `note` is set, which the decision under the settled text does.
function goesBySource(entry: StepWalk, text: string | undefined, note: boolean): boolean {
  const { byText, mismarked, kept } = keptUnder(entry, text);
  if (note) {
    entry.byText = byText;
    entry.mismarked = mismarked;
  }

  return readBackSource(entry.step, kept, text) !== entry.step.source;
}

// The base text, settled before any step is judged by it: the standing step carrying the first marked base part
// is judged by its own text: its role and text, then whether the store tells it from the response that would
// follow it once the steps its text dooms are gone (the standing steps after it that would read back as the
// other side's under that text); while it goes, the next such step is judged, and with none left the mirror is
// the text.
function settleBaseText(
  walked: StepWalk[],
  root: TrajectoryWithSteps,
): { readonly text: string | undefined; readonly marked: boolean } {
  let marked = false;
  for (;;) {
    const standing = walked.filter((entry) => entry.whole === undefined);
    const parts = basePartsOf(standing);
    const text = writtenBaseText(root, parts);
    const part = basePartOf(parts);
    const entry = standing.find(
      (own) => part !== undefined && own.survivors.some((survivor) => survivor.part === part),
    );
    if (entry === undefined) return { text, marked };

    const next = standing
      .slice(standing.indexOf(entry) + 1)
      .find((own) => !goesBySource(own, text, false));
    if (goesBySource(entry, text, true)) entry.whole = SOURCE_BY_TEXT;
    else if (apart(entry, next)) entry.whole = TELLS_APART;
    else return { text, marked };

    marked = true;
  }
}

// A kept bare item beside content the drops leave (the parts that would read back as the base part among them
// gone) takes the step's record: the step is read without it, and its own rules run again.
function dropBareRecord(entry: StepWalk, stepAt: readonly FieldKey[]): boolean {
  const kept = entry.survivors.flatMap((survivor) =>
    entry.byText.includes(survivor.index) ? [] : [survivor.part],
  );
  if (!bareBesideContent(entry.step, kept)) return false;

  entry.read = {
    ...entry.read,
    step: withoutRecord(entry.held, entry.step, stepAt, BARE_ITEM_PLACE),
  };
  entry.step = entry.read.step;
  entry.rules = [];
  Object.assign(entry, checkStep(entry.rules, entry.read, stepAt));

  return true;
}

// The base text is settled first; then a step goes whole when its role and the text left would read back as the
// other side's; the record drops run to their fixed point, since a call shifts only once an earlier call's going
// leaves its item unexpressed, and a kept bare item beside content left takes its step's record; then a response
// goes whole when the next step the drops leave is a response the store could not tell it from. A step gone
// changes what stands, so the marking runs until no step goes and no record goes, and a step gone stays gone.
function markWhole(walked: StepWalk[], root: TrajectoryWithSteps, at: readonly FieldKey[]): void {
  const standing = () => walked.filter((entry) => entry.whole === undefined);
  // Mark the standing steps `reason` names whole; whether any went.
  const mark = (reason: (entry: StepWalk, index: number, left: StepWalk[]) => string | undefined) =>
    standing().reduce((went, entry, index, left) => {
      const why = reason(entry, index, left);
      if (why === undefined) return went;

      entry.whole = why;

      return true;
    }, false);
  // Drop each standing step's records until no reading of it drops one (a step's drops read that step alone);
  // whether any went.
  const dropRecords = (): boolean => {
    let went = false;
    for (const entry of standing()) {
      const stepAt = [...at, "steps", entry.position];
      while (dropBareRecord(entry, stepAt) || dropShiftedRecords(entry, stepAt)) went = true;
    }

    return went;
  };
  let gone = true;
  while (gone) {
    const settled = settleBaseText(walked, root);
    const bySource = mark((entry) =>
      goesBySource(entry, settled.text, true) ? SOURCE_BY_TEXT : undefined,
    );
    const byRecord = dropRecords();
    const byNext = mark((entry, index, left) =>
      apart(entry, left[index + 1]) ? TELLS_APART : undefined,
    );
    gone = settled.marked || bySource || byRecord || byNext;
  }
}

// The times a standing step's lines carry, judged on the document every other drop leaves (`left`, whose steps
// are the kept ones in order, each read as the rules admitted it): the start and the end the drops leave it,
// against the lines the plan gives it; a checkpoint's one line carries its start, so an end that differs has no
// line.
function checkTimes(
  out: Out,
  left: AtifTrajectory,
  kept: readonly number[],
  at: readonly FieldKey[],
  blobs: Blobs,
): void {
  const steps = rootTrajectory(left).steps;
  for (const [index, position] of kept.entries()) {
    const step = steps[index];
    if (step === undefined) continue;

    const checkpoint = step.compaction !== undefined && step.source === "system";
    const ends = checkpoint
      ? { first: undefined, last: undefined, count: 1 }
      : lineEnds(admittedStep(step, blobs));
    checkLineTimes(out, step, [...at, "steps", position], ends);
  }
}

// Each standing response's stop reason, judged on the document every other drop leaves (`left`, as checkTimes
// reads it), since the drops move the last item the step writes.
function checkStopReasons(
  out: Out,
  left: AtifTrajectory,
  kept: readonly number[],
  at: readonly FieldKey[],
  blobs: Blobs,
): void {
  const steps = rootTrajectory(left).steps;
  for (const [index, position] of kept.entries()) {
    const step = steps[index];
    if (step !== undefined) {
      checkStopReason(out, admittedStep(step, blobs), [...at, "steps", position]);
    }
  }
}

// The kept context lines as the written file will hold them: the ones the drops leave, in the plan's order (the
// writer sorts the lines by ordinal, so the last end event is the last by ordinal, not by place in the record).
function plannedContextOf(body: PlannedBody): TrajectoryExtension["rollout"]["lines"] {
  return body.plan.lines.flatMap((line) => (line.kind === "context" ? [line.line] : []));
}

// The run's error is what the last turn's kept end event gives back: a declared one that differs from it (none
// kept included) goes whole, its own refused keys with it; the code and the message alone are compared, since
// the namespaces go by their own paths.
function checkEndError(
  out: Out,
  root: TrajectoryWithSteps,
  at: readonly FieldKey[],
  end: TurnEnd | undefined,
): void {
  const declared = root.trajectory.error;
  if (declared === undefined) return;

  const given = compact({ code: declared.code, message: declared.message });
  if (!isDeepStrictEqual(given, end?.error)) refuseWhole(out, [...at, "error"], END_EVENT_ONLY);
}

// Emit each step's refusals: a whole step names nothing beneath it; a step that stays names its own, a part that
// would read back as the base part by its path (the content whole when every survivor would, as the empty list
// left would read back as none), with nothing of its own named under a part so refused, and a base mark the
// writer cannot write by the mark's path, its part standing. Returns the positions of the steps that stay.
function admitSteps(out: Out, at: readonly FieldKey[], walked: readonly StepWalk[]): number[] {
  const kept: number[] = [];
  for (const entry of walked) {
    const { position, held, rules, survivors, byText, mismarked, whole } = entry;
    const stepAt = [...at, "steps", position];
    if (whole !== undefined) {
      refuseField(out, stepAt, whole);
      continue;
    }

    // One judgment per holder: a path the step's reading named under one it named whole (a call's shifted record
    // under the call gone whole for its marker's order) goes with it.
    const merged = [...held, ...rules];
    const ownKeys = merged.map((field) => fieldKeys(field.path));
    const own = merged.filter(
      (_field, i) =>
        !ownKeys.some((other, j) => j !== i && strictlyUnder(ownKeys[i] as FieldKey[], other)),
    );

    kept.push(position);
    const content = [...stepAt, "content"];
    const named =
      byText.length > 0 && byText.length === survivors.length
        ? [content]
        : byText.map((index) => [...content, index]);
    const assigned = admitAssignments(entry, stepAt);
    const covered = [...named, ...assigned.whole];
    out.push(...own.filter((field) => !underNamed(fieldKeys(field.path), covered)));
    out.push(...assigned.fields.filter((field) => !underNamed(fieldKeys(field.path), named)));
    for (const index of mismarked) {
      const mark = [...content, index, "extensions", VERBATIM_EXTENSION_NAMESPACE, "injected"];
      if (!underNamed(mark, named)) refuseField(out, mark, MISMARKED);
    }
    if (named[0] === content) {
      refuseField(out, content, NOTHING_LEFT);
      continue;
    }

    for (const index of byText) refuseField(out, [...content, index], BASE_BY_TEXT);
  }

  return kept;
}

/** The plan of the body the drops so far leave, the steps it was planned from (the plan's step index is theirs), and the given index of each context line the plan reads. */
interface PlannedBody {
  readonly plan: Plan;
  readonly steps: readonly Step[];
  readonly lines: readonly number[];
}

// The body as the writer would plan it for the document the drops so far leave: its steps, each as the rules
// admitted it (admittedStep), beside the kept context lines left, each line's given index kept for the paths the
// plan names.
function plannedBody(
  document: AtifTrajectory,
  out: Out,
  rollout: KeptRollout | undefined,
  id: string,
  blobs: Blobs,
): PlannedBody {
  const left = withoutFolded(document, out);
  const kept = left.extensions.find((record) => isKeptRecord(record, id));
  const context = (kept?.extension.data as TrajectoryExtension | undefined)?.rollout.lines ?? [];
  const named = namedKeys(out);
  const lines =
    rollout === undefined
      ? []
      : rollout.data.rollout.lines.flatMap((_line, j) => {
          const at = ["extensions", rollout.index, "extension", "data", "rollout", "lines", j];

          return underNamed(at, named) ? [] : [j];
        });

  const headers = laterHeaderOrdinals(kept?.extension.data as TrajectoryExtension | undefined);
  const { steps } = rootTrajectory(left);
  const admitted = steps.map((step) => admittedStep(step, blobs));

  return { plan: planLines(admitted, context, headers), steps, lines };
}

// The reader gives a usage line to the response open when it arrives while that response has none, so a kept
// usage line of the rollout record the plan places there would read back as that response's metrics and model,
// or split the response at it; every such line goes, since each would attach once the ones before it had.
function checkUsageLines(out: Out, rollout: KeptRollout, body: PlannedBody): void {
  const named = namedKeys(out);
  for (const index of attachedUsageLines(body.plan)) {
    const at: FieldKey[] = [
      "extensions",
      rollout.index,
      "extension",
      "data",
      "rollout",
      "lines",
      body.lines[index] ?? index,
    ];
    if (!underNamed(at, named)) refuseField(out, at, USAGE_ATTACHES);
  }
}

/**
 * The holders the reader writes a record under verbatim's namespace on: a step, an action, and a content part
 * that is no action marker; the shared helper names a payload at any other (the header, the agent, a model,
 * metrics, a compaction, a marker, an output part, and every record the rollout has no field for) by the
 * namespace's path.
 */
function recordWritten(document: AtifTrajectory): (holder: readonly FieldKey[]) => boolean {
  return (holder) => {
    const [, index, section, position, list, member] = holder;
    if (section !== "steps" || typeof index !== "number" || typeof position !== "number") {
      return false;
    }
    if (holder.length === 4) return true;
    if (holder.length !== 6 || typeof member !== "number") return false;
    if (list === "actions") return true;

    const part = document.trajectories[index]?.steps[position]?.content?.[member];

    return list === "content" && part !== undefined && part.type !== "action";
  };
}

// The derivations count the steps as the file reads them back, the writer's own projection of each (its lines'
// times, its stop reason), and the status is the kept end event's first.
function refuseProjected(
  out: Out,
  document: AtifTrajectory,
  byStep: Plan["byStep"],
  end: TurnEnd | undefined,
  now: string,
  blobs: Blobs,
): void {
  const root = rootTrajectory(document);
  refuseDerived(out, document, (entry) => {
    if (entry.trajectory_id !== root.trajectory_id) return {};

    const steps = projectedSteps(entry.steps, byStep, now, blobs);

    return {
      steps,
      header: compact({
        status: end?.status,
        start_time: trajectoryStart(entry.trajectory, steps[0], now),
      }),
    };
  });
}

// The steps as the file reads them back (`projected`), each read as the rules admitted it, under the planned
// lines of its position and the write instant.
function projectedSteps(
  steps: readonly Step[],
  byStep: Plan["byStep"],
  now: string,
  blobs: Blobs,
): Step[] {
  return steps.map(
    (step, position) => projected(admittedStep(step, blobs), byStep[position] ?? [], now).step,
  );
}

/**
 * Every field of the document the rollout has no place for, in document order: the root trajectory's header and
 * agent, its steps with their parts and actions (an image by digest held to `blobs`), the mirror of the base
 * step as the drops leave it, every other trajectory record whole, and the kept usage lines the written file
 * would give to a response; `settle` then reads the model every turn context and usage record carries.
 *
 * `workspace` is the one the rollout is written for, the cwd the thread resumes under, which the thread's
 * environment is held to. `now` is the instant a line with no time of its own takes, the writer's when it admits
 * the document it renders, so the admission holds the document to what the file will read back.
 *
 * @throws {UnwritableDocumentError} the document holds no trajectory, or the root's id is not well formed (the
 * thread id is its hash); `settle` throws it where the document writes a turn context or usage record and names no
 * model
 */
export function admission(
  document: AtifTrajectory,
  workspace: string,
  blobs: Blobs,
  now: string = new Date().toISOString(),
): Admission {
  const out: Out = [];
  const root = rootTrajectory(document);
  // The thread id is the root's id hashed (threadIdOf), so an unspelled one goes before any rule reads it; the
  // rollout carries no other trajectory.
  unspelledIds(document, HARNESS_NAME);
  const at = trajectoryKeys(document, rootIndex(document));
  checkHeader(out, root, at, workspace);
  const walked = walkSteps(root, at, blobs);
  markWhole(walked, root, at);
  const kept = admitSteps(out, at, walked);
  const baseParts = basePartsOf(walked);
  checkMirror(out, root, baseParts, at);
  for (const [index, entry] of document.trajectories.entries()) {
    if (entry !== root) refuseField(out, ["trajectories", index], ONE_THREAD);
  }
  // The writer reads the first rollout record of the root; a second one is a record it does not read.
  let read = false;
  refuseDocumentRecords(out, document, {
    extension: (record) => {
      if (read || !isKeptRecord(record, root.trajectory_id)) return false;
      read = true;

      return true;
    },
  });
  const rollout = checkKeptRecord(out, document, root.trajectory_id);
  checkKeptBase(out, rollout, root, walked);
  // A compaction's pair with the usage record before it is read off the written order, planned before the ids.
  const pairing = plannedBody(document, out, rollout, root.trajectory_id, blobs);
  checkUniqueIds(out, walked, at, kept, rollout, usageBeforeCompactions(pairing, kept));
  // The plan reads the document less every drop so far, a record refused for the id it carries included.
  const body = plannedBody(document, out, rollout, root.trajectory_id, blobs);
  // The thread's start is judged before the times, on the first surviving step as the writer lays it (its first
  // line's time), so the times judged against a refused start stand.
  const [position] = kept;
  const first = rootTrajectory(withoutFolded(document, out)).steps[0];
  checkStart(
    out,
    root,
    at,
    position === undefined || first === undefined
      ? undefined
      : { position, candidates: startCandidates(first, body.plan.byStep[0] ?? [], now) },
  );
  const modelLine = writesTurnContext(body.plan);
  checkAgentModel(out, root.trajectory.agent, [...at, "agent"], modelLine);
  if (rollout !== undefined) checkUsageLines(out, rollout, body);
  checkUsageBeforeTurn(out, rollout, body);
  checkRemovedLines(out, rollout, body);
  refuseEncoding(out, document, ENCODING);
  // After the leaf walk, so a provider it named counts as gone.
  checkKeptProvider(out, rollout, root, at);
  refuseUnwrittenNamespace(out, document, recordWritten(document));
  // A step's times and stop reason are judged last, on the step the other drops leave it.
  const settled = withoutFolded(document, out);
  checkTimes(out, settled, kept, at, blobs);
  checkStopReasons(out, settled, kept, at, blobs);
  // The run's end is the last turn's kept end event's, as the written file orders the lines the drops leave;
  // the file derives it otherwise.
  const settledBody = plannedBody(document, out, rollout, root.trajectory_id, blobs);
  const end = turnEndOf(plannedContextOf(settledBody));
  checkEndError(out, root, at, end);
  refuseProjected(out, document, settledBody.plan.byStep, end, now, blobs);

  const names = rollout === undefined ? [] : [...rollout.ancestors, rollout.leaf];
  const baseText = writtenBaseText(root, baseParts);

  return {
    fields: out,
    names,
    baseText,
    // Settled on the pass that names no field alone, the document whole: a model carried by a refused step is
    // none of the document the writer builds from, and the walk's refusal of that step comes first.
    settle: () => ({
      model: modelLine ? requiredModel(document) : undefined,
      steps: walked.map((entry) => admittedOf(entry)),
    }),
  };
}

/** The fields of one pass alone, the walk as the shared helper and the tests run it. */
export function unsupportedFields(
  document: AtifTrajectory,
  workspace: string,
  blobs: Blobs,
): UnsupportedField[] {
  return admission(document, workspace, blobs).fields;
}

/** The store's walk: this plug-in's admission over the document and its blobs under the target's workspace, its fields alone. */
export const walk: SessionWalk = (document, target) =>
  unsupportedFields(document.trajectory, target.workspace, document.blobs);

/** The root trajectory's compaction steps with no kept record, each refused whole under `why`: what a profile with no compacted record cannot write (a kept record is written as read, the exemplar unread). */
export function unwritableCompactions(document: AtifTrajectory, why: string): UnsupportedField[] {
  const out: Out = [];
  const at = trajectoryKeys(document, rootIndex(document));
  rootTrajectory(document).steps.forEach((step, position) => {
    if (step.compaction === undefined) return;
    if (extensionOf<CompactionExtension>(step)?.compacted !== undefined) return;

    refuseField(out, [...at, "steps", position, "compaction"], why);
  });

  return out;
}
