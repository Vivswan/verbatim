// The claude-code walk over a step: its calls and their results, its model and metrics, and the turn and response
// content rules, ending in `checkStep`; the part rules are parts.ts, the retained records and the rows they restore
// rows.ts, and the trajectory, header, environment and link rules, with the walk's entry, stay in walk.ts. Every
// path named is one the CLI can drop, and none under a record refused whole.

import { isDeepStrictEqual } from "node:util";
import { difference, isEmptyObject, omit } from "es-toolkit";
import { appendedMarkers } from "../../../atif/document/model.ts";
import type { Action, ActionPart, ContentPart, Step } from "../../../atif/document/records.ts";
import { verbatimExtension } from "../../../atif/document/records.ts";
import type { FieldKey } from "../../../shared/json.ts";
import { pathUnder } from "../../contract/walk/paths.ts";
import {
  allRefused,
  knownRecord,
  refuseField,
  refuseReadBack,
  refuseWhole,
} from "../../contract/walk/walk.ts";
import { readsBackAs } from "../harness/end-state.ts";
import {
  type Attachment,
  NAMESPACE_KEYS,
  type RenderedFragment,
  type RowRecord,
  type StoreRow,
  SYNTHETIC_KIND,
  SYNTHETIC_MODEL,
} from "../harness/records.ts";
import { CUT_TOOL, outputCutOf } from "../session/output-cut.ts";
import { blockOfPart } from "../store/parts.ts";
import {
  type AnsweredCall,
  isNoticeStep,
  type ResultPlan,
  recordKeys,
  stepGroups,
  turnRowOf,
} from "../store/retained.ts";
import type { Faults, Walk } from "./identities.ts";
import { REFUSED_STEP, type ResultStanding, type StepJudgment } from "./identities.ts";
import {
  checkPart,
  extrasStand,
  goneOf,
  injectedLeft,
  judgedBySlot,
  judgedParts,
  pushJudged,
  refuseUncarriedMarks,
  standingOutput,
} from "./parts.ts";
import {
  ABOVE_OUTPUT,
  ACTION_ORDER,
  ALL_REFUSED,
  BELOW_CACHE,
  BOUNDARY_ONLY,
  CACHE_COUNTS,
  COUNTS_MISSING,
  EMPTY_ARGUMENTS,
  EMPTY_LIST,
  type EndSource,
  FALSE_FLAG,
  KEPT,
  LAYOUT_UNFILLED,
  NAMELESS_MODEL,
  NAMESPACE,
  NO_BLOCK_LEFT,
  NO_FIELD,
  NOT_HARNESS,
  NOTICE_ONLY,
  NOTICE_TEXT,
  ONE_ROW_END,
  ONE_TIME,
  type Out,
  RENDERED_UNFILLED,
  RESPONSE_ONLY,
  RESULT_END,
  RESULT_FIELDS,
  readsBackReason,
  type Surviving,
  SYNTHETIC_EMPTY,
  SYNTHETIC_RESPONSE,
  TAIL_EMPTY,
  UNANSWERED_RESULT,
  UNRENDERED,
  UNWRITTEN_RECORD,
  USAGE_COUNTS,
  ZERO_COUNT,
  ZERO_COUNTS,
} from "./reasons.ts";
import {
  attachmentRowOf,
  carriedMark,
  checkTail,
  claimed,
  encodingReasons,
  held,
  markOfRow,
  NAMESPACE_WORDS,
  noticePlaced,
  planned,
  recordKindOf,
  refuseSharedRows,
  resultLineFault,
  retained,
  rowReplaced,
  wholeStepRefusal,
  withoutUnwrittenSummary,
} from "./rows.ts";

// The call as the rows will hold it: as given while a part of its output stands, else without its output and the
// result fields that rode on it; with its result row's entries while the record stands (none for a fresh result,
// or for an unanswered call, which the plan never reads).
function checkAction(
  out: Out,
  action: Action,
  at: readonly FieldKey[],
  walk: Walk,
  response: RowRecord | undefined,
  answeredCalls: ReadonlySet<string>,
): AnsweredCall {
  knownRecord(out, action, at, {
    kept: KEPT.action,
    noField: NO_FIELD,
    namespace: { written: NAMESPACE_KEYS.action, words: NAMESPACE_WORDS },
  });
  if (action.arguments !== undefined && isEmptyObject(action.arguments)) {
    refuseField(out, [...at, "arguments"], EMPTY_ARGUMENTS);
  }
  // An output every part of which goes is folded away, the call then unanswered and its record never written: no
  // rule of a written row holds that record, which goes by its path rather than in silence; an output given empty
  // is an empty result row, written as any.
  const standing = standingOutput(out, action, at, walk);
  const measured = standing.length === 0 || measuredCut(out, action, at, walk, standing);
  const answered =
    action.output !== undefined &&
    (action.output.length === 0 || (standing.length > 0 && measured));
  if (!answered) return unansweredCall(out, action, at);

  const trusted = retained(out, action, "result", at, walk, (result) =>
    resultLineFault(action, result, response, answeredCalls),
  );
  const record = claimed(out, trusted, at, walk, action);
  if (action.errored === false) refuseField(out, [...at, "errored"], FALSE_FLAG);

  return { action, entries: record?.entries ?? [] };
}

// A call left without an output: its result fields and its record go by their paths, in the pass that left it,
// the record whole over whatever a rule before named under it, and never claimed, so a tail naming its row is
// refused in the same pass.
function unansweredCall(out: Out, action: Action, at: readonly FieldKey[]): AnsweredCall {
  for (const key of RESULT_FIELDS) {
    if (action[key] !== undefined) refuseField(out, [...at, key], UNANSWERED_RESULT);
  }
  if (verbatimExtension("action", action)?.record !== undefined) {
    refuseWhole(out, recordKeys(at), UNWRITTEN_RECORD);
  }
  const unanswered = omit(action, ["output", "errored", "end_time"]);

  return { action: unanswered, entries: [] };
}

// A Bash output past the harness's limit is cut as measured (session/output-cut.ts) over the content the standing
// parts write as, the one the writer cuts (contentOfParts): a text part whose extras this pass took counting as
// bare, any other standing parts as their blocks, built for the cut tool's results alone. One whose stored form is
// unmeasured loses every standing part whole by its path, which folds the call away as an output with no part left
// is. The cut reads the result alone, never its record, so the verdict stands whatever the record rules after it
// decide.
function measuredCut(
  out: Out,
  action: Action,
  at: readonly FieldKey[],
  walk: Walk,
  standing: readonly number[],
): boolean {
  if (action.name !== CUT_TOOL) return true;

  const output = action.output ?? [];
  const parts = standing.flatMap((index) => {
    const part = output[index];

    return part === undefined ? [] : [part];
  });
  const [firstIndex] = standing;
  const [first] = parts;
  const bare =
    parts.length === 1 &&
    first?.type === "text" &&
    firstIndex !== undefined &&
    !extrasStand(first, [...at, "output", firstIndex], goneOf(out, walk))
      ? first.text
      : undefined;
  const content = bare ?? parts.map((part) => blockOfPart(part, [], walk.blobs));
  const cut = outputCutOf(action.name, action.errored === true, content);
  if (cut.kind !== "unmeasured") return true;

  for (const index of standing) refuseWhole(out, [...at, "output", index], cut.why);

  return false;
}

// A model is written by its name: one naming the synthetic model goes whole (the harness's own row, which the
// reader gives back as a system step), as does a record with nothing carried or with no name (verbatim's
// namespace alone included); else its keys outside the table go. A response's and the trajectory's agent's model
// are judged here alike, the trajectory's standing in for a response naming none.
export function checkModel(
  out: Out,
  model: NonNullable<Step["model"]>,
  at: readonly FieldKey[],
): void {
  if (model.name === SYNTHETIC_MODEL) {
    refuseField(out, at, SYNTHETIC_RESPONSE);
  } else if (allRefused(model, KEPT.model)) {
    refuseField(out, at, ALL_REFUSED);
  } else if (model.name === undefined) {
    refuseField(out, at, NAMELESS_MODEL);
  } else {
    knownRecord(out, model, at, { kept: KEPT.model, noField: NO_FIELD });
  }
}

// A response's usage goes whole when nothing in it has a field, or when it lacks a count the row always writes
// (a recorded response with that lack has no row at all, wholeStepRefusal); else its keys outside the table go, a
// zero cache or reasoning count (read back as absent), and the cache counts an input does not cover (the row
// writes the uncached input, which cannot be negative), the input standing.
function checkMetrics(
  out: Out,
  metrics: NonNullable<Step["metrics"]>,
  at: readonly FieldKey[],
  faults: Faults,
): void {
  if (allRefused(metrics, KEPT.metrics)) {
    refuseField(out, at, ALL_REFUSED);
    return;
  }
  const input = metrics.input_tokens;
  const output = metrics.output_tokens;
  if (
    !held(input, [...at, "input_tokens"], faults) ||
    !held(output, [...at, "output_tokens"], faults)
  ) {
    refuseField(out, at, COUNTS_MISSING);
    for (const why of encodingReasons(at, USAGE_COUNTS, faults)) refuseField(out, at, why);
    return;
  }

  knownRecord(out, metrics, at, { kept: KEPT.metrics, noField: NO_FIELD });
  for (const count of ZERO_COUNTS) {
    if (metrics[count] === 0) refuseField(out, [...at, count], ZERO_COUNT);
  }
  if ((metrics.reasoning_tokens ?? 0) > output) {
    refuseField(out, [...at, "reasoning_tokens"], ABOVE_OUTPUT);
  }
  const { cache_read_tokens = 0, cache_write_tokens = 0 } = metrics;
  if (input >= cache_read_tokens + cache_write_tokens) return;

  for (const count of CACHE_COUNTS) {
    if ((metrics[count] ?? 0) > 0) refuseField(out, [...at, count], BELOW_CACHE);
  }
}

// A boundary step holds neither content nor calls; a notice step makes no calls and carries content only where its
// row has a text; another person's step holds no calls. Their markers go with them where the content is checked
// (checkContent), under no content refused whole.
function checkTurnCalls(
  out: Out,
  step: Step,
  at: readonly FieldKey[],
  record: RowRecord | undefined,
): void {
  if (step.source === "system" && step.compaction !== undefined) {
    for (const key of ["content", "actions"] as const) {
      if (step[key] !== undefined) refuseField(out, [...at, key], BOUNDARY_ONLY);
    }
    return;
  }
  if (isNoticeStep(step, record)) {
    const texted = typeof record?.entries[0]?.row.content === "string";
    if (step.actions !== undefined) refuseField(out, [...at, "actions"], NOTICE_ONLY);
    if (!texted && step.content !== undefined) refuseField(out, [...at, "content"], NOTICE_ONLY);
    return;
  }
  if (step.actions !== undefined) refuseField(out, [...at, "actions"], RESPONSE_ONLY);
}

// A response's stop reason as the row will spell it: an API word given as the ATIF word, or `completed` on a
// response whose calls stand (a marker among the surviving parts for each; a response with calls stopped to call
// tools), reads back as the table's word, so it goes by its path naming that word.
function checkStopReason(out: Out, step: Step, at: readonly FieldKey[], left: Surviving): void {
  if (step.stop_reason === undefined) return;

  const call = left.parts.some((part) => part.type === "action");
  const back = readsBackAs(step.stop_reason, call);
  if (back !== undefined) {
    refuseReadBack(out, [...at, "stop_reason"], back, readsBackReason);
  }
}

// A person's or the harness's step: a response row alone holds a model, a stop reason, usage, and calls; its one
// row carries one time, the step's start; a compaction is the harness's boundary row, which a person's step never
// is, and the boundary row with its summary row hold the summary alone.
function checkTurnStep(
  out: Out,
  step: Step,
  at: readonly FieldKey[],
  record: RowRecord | undefined,
): void {
  if (step.source === "user" && step.compaction !== undefined) {
    refuseField(out, [...at, "compaction"], NOT_HARNESS);
  }
  checkTurnCalls(out, step, at, record);
  for (const key of ["model", "stop_reason", "metrics"] as const) {
    if (step[key] !== undefined) refuseField(out, [...at, key], RESPONSE_ONLY);
  }
  if (step.end_time !== undefined) refuseField(out, [...at, "end_time"], ONE_TIME);
}

// An attachment row renders nothing, which takes no content, or fragments its record keeps the layout of, which
// the parts left after their own drops fill, or the content goes whole (each part left by its path, the fold
// lifting them, own reasons first) and the layout with it, since the row then writes unrendered. An empty content
// is a list the row cannot tell from none, which fills no layout either.
function checkAttachmentContent(
  out: Out,
  step: Step,
  row: StoreRow,
  at: readonly FieldKey[],
  walk: Walk,
): void {
  const parts = step.content ?? [];
  const kind = String((row.attachment as Attachment | undefined)?.type);
  const contentAt = [...at, "content"];
  const fragments = Array.isArray(row.rendered) ? (row.rendered as RenderedFragment[]) : undefined;
  if (fragments === undefined) {
    if (step.content !== undefined) {
      refuseField(out, contentAt, parts.length === 0 ? EMPTY_LIST : `the ${kind} ${UNRENDERED}`);
    }
    return;
  }
  if (step.content !== undefined && parts.length === 0) refuseField(out, contentAt, EMPTY_LIST);

  const { judged, filled } = judgedBySlot(step, fragments, contentAt, walk);
  const standing = judged.filter(({ stands }) => stands).map(({ index }) => index);
  refuseUncarriedMarks(out, parts, standing, contentAt, kind);
  for (const { own } of judged) out.push(...own);
  if (filled) return;

  for (const index of standing) {
    refuseWhole(out, [...contentAt, index], `the ${kind} ${LAYOUT_UNFILLED}`);
  }
  refuseField(out, [...recordKeys(at), "entries", 0, "row", "rendered"], RENDERED_UNFILLED);
}

// Whether a notice's content stands to be judged as a turn's text rendered as a bare string: a notice without a
// text had its content refused whole (checkTurnCalls); one with a text holds one text part, whose extras the bare
// string drops (checkPartPayload), any other content going whole; with no content at all (the part dropped) the
// row keeps its own string.
function noticeTextStands(
  out: Out,
  step: Step,
  at: readonly FieldKey[],
  record: RowRecord | undefined,
): boolean {
  if (typeof record?.entries[0]?.row.content !== "string") return false;

  const parts = step.content;
  if (parts === undefined) return false;
  if (parts.length === 1 && parts[0]?.type === "text") return true;

  refuseField(out, [...at, "content"], NOTICE_TEXT);

  return false;
}

// The parts of a step that is no response, checked as its row holds them, and the ones that survive: a boundary
// row holds none (its content went whole with its calls), an attachment row's fill its fragments
// (checkAttachmentContent), a notice row's one text is its bare string, a person's row every part with the markers
// of its calls going as the calls do. An empty content is a list the row cannot tell from none, and a person's row
// opening with a result block is read as a result (the harness's own response row never is); a tail's parts go
// back after its row's results (`tailed`),
// where any result block would read as one past the row's others. What comes back is how many parts stand, since
// a tail left with none would vanish from its row.
function checkTurnContent(
  out: Out,
  step: Step,
  at: readonly FieldKey[],
  walk: Walk,
  record: RowRecord | undefined,
  tail: StoreRow | undefined,
): number {
  const tailed = tail !== undefined;
  const parts = step.content ?? [];
  if (step.source === "system" && step.compaction !== undefined) return 0;
  const notice = isNoticeStep(step, record);
  if (notice && !noticeTextStands(out, step, at, record)) return 0;

  const attachment = attachmentRowOf(step, record);
  if (attachment !== undefined) {
    checkAttachmentContent(out, step, attachment, at, walk);
    return 0;
  }
  if (step.content !== undefined && parts.length === 0) {
    refuseField(out, [...at, "content"], EMPTY_LIST);
    return 0;
  }

  // The harness's own response row is never read as a result row, so no block of it opens one.
  const synthetic = turnRowOf(step, record?.entries[0], injectedLeft(step)).kind === SYNTHETIC_KIND;
  const { judged, openers } = judgedParts(
    step,
    [...parts.keys()],
    at,
    walk,
    !tailed && !synthetic,
    notice,
  );
  const standing = judged.filter(({ index, stands }) => stands && !openers.includes(index));
  refuseUncarriedMarks(
    out,
    parts,
    standing.map(({ index }) => index),
    [...at, "content"],
    tail === undefined ? carriedMark(step, record) : markOfRow(tail),
  );

  return pushJudged(out, judged, openers, parts, [...at, "content"], tailed);
}

// The end a response reads back with (EndSource): its start, when its one row is all there is; the time of the
// result row that stands last in the file, when one does (the rows placed and timed as the plan says: by line, a
// result without an end at the time of the one before it in the rows' order, or the start); its own, when a
// response row stands last after every result, which carries the step's end as given.
function endReadBack(step: Step, left: Surviving): EndSource {
  const { restored, response, results, times } = left.plan;
  if (results.length === 0) {
    return left.parts.length > 1 ? { carried: true } : { carried: false, time: step.start_time };
  }

  const last = results.at(-1);
  const responseLast = restored
    ? Math.max(...response.map((group) => group.line ?? Number.NEGATIVE_INFINITY))
    : Number.NEGATIVE_INFINITY;
  if (last === undefined || responseLast > (last.line ?? Number.NEGATIVE_INFINITY)) {
    return { carried: true };
  }

  return { carried: false, time: times.get(last.action.action_id) };
}

// A response's end stands only where a row of its own carries it; elsewhere it reads back as another time (one
// unknown here, where neither the step nor its call names a time, is the chain's), and an end given otherwise is
// refused by its path.
function checkEnd(out: Out, step: Step, at: readonly FieldKey[], left: Surviving): void {
  if (step.end_time === undefined) return;

  if (left.plan.results.length > 0) {
    const end = endReadBack(step, left);
    if (!end.carried && end.time !== step.end_time) {
      refuseField(out, [...at, "end_time"], RESULT_END);
    }
    return;
  }
  if (left.parts.length <= 1 && step.end_time !== step.start_time) {
    refuseField(out, [...at, "end_time"], ONE_ROW_END);
  }
}

// The calls as the reader gives them back, the markers' in content order and then the ones ATIF appends for the
// calls no part names (appendedMarkers), against the list as given: equal, the list stands; else the calls go
// with their markers, since the reader gives them back in block order.
function callsInOrder(
  parts: readonly ContentPart[],
  markers: readonly number[],
  appended: readonly ActionPart[],
  actions: readonly Action[],
): boolean {
  const named = [
    ...markers.map((index) => (parts[index] as ActionPart).action_id),
    ...appended.map((part) => part.action_id),
  ];

  return isDeepStrictEqual(
    actions.map((action) => action.action_id),
    named,
  );
}

// The parts of a response that survive their own rules, by index.
function survivingParts(out: Out, step: Step, at: readonly FieldKey[], walk: Walk): number[] {
  const parts = step.content ?? [];
  const named = new Set<string>();
  const survivors: number[] = [];
  for (const [index, part] of parts.entries()) {
    if (
      checkPart(out, part, [...at, "content", index], { actions: step.actions ?? [], named, walk })
    ) {
      survivors.push(index);
      if (part.type === "action") named.add(part.action_id);
    }
  }

  return survivors;
}

// A response's parts and calls as the rows will hold them: every part by its block's rule, each call where its
// marker stands or after the content where no part names it (the markers ATIF appends, which read back there),
// listed in that order, and an empty list of parts or of calls as none.
function checkResponseContent(
  out: Out,
  step: Step,
  at: readonly FieldKey[],
  walk: Walk,
  record: RowRecord | undefined,
): Surviving {
  const parts = step.content ?? [];
  const actions = step.actions ?? [];
  const own: Out = [];
  if (step.actions !== undefined && actions.length === 0) {
    refuseField(own, [...at, "actions"], EMPTY_LIST);
  }
  if (step.content !== undefined && parts.length === 0) {
    refuseField(own, [...at, "content"], EMPTY_LIST);
  }

  const survivors = survivingParts(own, step, at, walk);
  refuseUncarriedMarks(own, parts, survivors, [...at, "content"], undefined);
  const markers = survivors.filter((index) => parts[index]?.type === "action");
  const appended = appendedMarkers(step);
  if (!callsInOrder(parts, markers, appended, actions)) {
    // The calls go whole with their markers, so nothing named under either stands.
    const whole = [[...at, "actions"], ...markers.map((index) => [...at, "content", index])];
    out.push(...own.filter((field) => !whole.some((keys) => pathUnder(field.path, keys))));
    if (step.actions !== undefined) refuseField(out, [...at, "actions"], ACTION_ORDER);
    for (const index of markers) refuseField(out, [...at, "content", index], ACTION_ORDER);

    const left = difference(survivors, markers).map((index) => parts[index] as ContentPart);

    return { parts: left, plan: planned(walk, step, at, left, record, []) };
  }

  out.push(...own);
  const answered = new Set(
    actions.flatMap((action) => (action.output === undefined ? [] : [action.action_id])),
  );
  const calls = actions.map((action, index) =>
    checkAction(out, action, [...at, "actions", index], walk, record, answered),
  );
  const left = [...survivors.map((index) => parts[index] as ContentPart), ...appended];
  const answeredCalls = calls.filter(({ action }) => action.output !== undefined);
  const plan = planned(walk, step, at, left, record, answeredCalls);
  refuseSharedRows(out, actions, answeredCalls, plan, at, walk);

  return { parts: left, plan };
}

/** What the rules before a turn's content settled: the record it trusted, the result row its tail stands on, and the line a notice goes back to. */
interface TurnPlacement {
  readonly record: RowRecord | undefined;
  readonly tail: ResultStanding | undefined;
  readonly noticeAt: number | undefined;
}

// A turn's or a compaction's own fields and content, then its judgment: a standing tail, a notice placed back, or
// the rows it writes. The harness's own response row holds a block or none at all, so a step mapping to one with
// no part standing goes whole, its claim given back.
function checkTurn(
  out: Out,
  own: Out,
  step: Step,
  at: readonly FieldKey[],
  walk: Walk,
  { record, tail, noticeAt }: TurnPlacement,
): StepJudgment {
  checkTurnStep(own, step, at, record);
  if (step.compaction !== undefined && step.source === "system") {
    knownRecord(own, step.compaction, [...at, "compaction"], {
      kept: KEPT.compaction,
      noField: NO_FIELD,
    });
  }
  const left = checkTurnContent(own, step, at, walk, record, tail?.row);
  if (
    left === 0 &&
    turnRowOf(step, record?.entries[0], injectedLeft(step)).kind === SYNTHETIC_KIND
  ) {
    refuseField(out, at, SYNTHETIC_EMPTY);
    if (record !== undefined) walk.uuids.release(record);

    return REFUSED_STEP;
  }

  const emptied = tail !== undefined && left === 0;
  if (emptied) refuseField(own, [...at, "extensions", NAMESPACE, "tail"], TAIL_EMPTY);
  out.push(...own);
  if (tail !== undefined && !emptied) return { kind: "tail", row: String(tail.row.uuid) };
  if (noticeAt !== undefined) return { kind: "notice", line: noticeAt };

  return { kind: "rows", groups: stepGroups(step, { record, tailed: false }) };
}

// A response's own fields, content and calls, then its end; a response left with no block goes whole (nothing
// comes back), else its plan does.
function checkResponseStep(
  out: Out,
  own: Out,
  step: Step,
  at: readonly FieldKey[],
  walk: Walk,
  record: RowRecord | undefined,
): ResultPlan | undefined {
  if (step.compaction !== undefined) refuseField(own, [...at, "compaction"], NOT_HARNESS);
  if (step.model !== undefined) checkModel(own, step.model, [...at, "model"]);
  if (step.metrics !== undefined) checkMetrics(own, step.metrics, [...at, "metrics"], walk.faults);
  const left = checkResponseContent(own, step, at, walk, record);
  if (left.parts.length === 0) {
    refuseField(out, at, NO_BLOCK_LEFT);
    return undefined;
  }

  // The step's held result rows are placed as the writer places them: the start a tail after them must have, and
  // the order the tails must come in.
  walk.uuids.place(left.plan);
  checkEnd(own, step, at, left);
  checkStopReason(own, step, at, left);
  out.push(...own);

  return left.plan;
}

// A response's own fields have their rules; another step's kind refuses them whole, so no leaf is named under
// them, and only the boundary row's compaction has its keys looked at. A person's calls go whole (checkTurnStep)
// and their markers with them (checkTurnContent), so nothing under them is named again.
export function checkStep(out: Out, step: Step, at: readonly FieldKey[], walk: Walk): StepJudgment {
  const own: Out = [];
  const { faults } = walk;
  const trusted = retained(own, step, recordKindOf(step), at, walk, (held) =>
    rowReplaced(step, held),
  );
  const { record, noticeAt } = noticePlaced(
    own,
    step,
    claimed(own, withoutUnwrittenSummary(own, step, trusted, at), at, walk),
    at,
    walk,
  );
  const whole = wholeStepRefusal(step, record, at, faults);
  if (whole.length > 0) {
    for (const why of whole) refuseField(out, at, why);
    return REFUSED_STEP;
  }

  knownRecord(own, step, at, {
    kept: KEPT.step,
    noField: NO_FIELD,
    namespace: { written: NAMESPACE_KEYS.step, words: NAMESPACE_WORDS },
  });
  const tail = checkTail(own, step, at, walk);
  if (step.source !== "agent") {
    return checkTurn(out, own, step, at, walk, { record, tail, noticeAt });
  }

  const plan = checkResponseStep(out, own, step, at, walk, record);

  return plan === undefined ? REFUSED_STEP : { kind: "rows", groups: stepGroups(step, { plan }) };
}
