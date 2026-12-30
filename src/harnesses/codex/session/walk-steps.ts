// The codex walk over a step: its retained records (held to the shape the reader wrote, else set aside), its parts
// and images, its calls and their outputs, its line times, its usage, and the response and turn rules, ending in
// `checkStep` and the source and base-part rules that read a step back; the agent, the kept rollout, the ids, the
// header, and the admission that ties the passes together stay in unsupported.ts.

import type { Blobs } from "../../../atif/document/blobs.ts";
import type {
  Action,
  ContentPart,
  MediaPart,
  Step,
  StepMetrics,
  StepSource,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../atif/document/records.ts";
import { type FieldKey, fieldPath } from "../../contract/paths.ts";
import {
  allRefused,
  refuseField,
  refuseKeys,
  refuseNamespaces,
  refuseWhole,
} from "../../contract/records.ts";
import { BASE_INSTRUCTIONS, blockEligible, blockKind } from "../harness/blocks.ts";
import type {
  ActionExtension,
  CompactionExtension,
  PartExtension,
  StepExtension,
} from "../harness/records.ts";
import { inputTexts, isCallKind, messageRole, planItems, slotTime } from "../store/plan.ts";
import { type RecordKind, recordFault } from "../store/record-schema.ts";
import {
  exitedNonZero,
  extensionOf,
  type ImageCarriage,
  imageCarriage,
  isBareItemKind,
  isSpelled,
  mediaTypeCarried,
} from "../store/util.ts";
import {
  type Assignments,
  assignmentsOf,
  blockCandidate,
  type Holder,
  ITEM_INDEX,
  ITEM_SHIFT,
  keptItemsOf,
  UNEXPRESSED_ITEM,
  unrecorded,
  withoutRecordKey,
} from "./assignments.ts";
import {
  ALL_REFUSED,
  BARE_ITEM_PLACE,
  BLOB_IMAGE,
  BLOB_IMAGE_SIZE,
  CACHE_COUNTS,
  CALL_GONE,
  CALL_INDEX,
  CALL_ONLY,
  COMPACTED_ONLY,
  COUNTS_MISSING,
  CUSTOM_INPUT,
  DATA_IMAGE_SIZE,
  DATA_IMAGE_TYPE,
  EMPTY_ARGUMENTS,
  EMPTY_LIST,
  EMPTY_REASONING,
  END_ON_LINE,
  END_WITHOUT_OUTPUT,
  FAILED_BY_OUTPUT,
  FALSE_FLAG,
  type Faults,
  type Held,
  ITEM_KINDS,
  KEPT,
  MARKER_ORDER,
  MEDIA_TYPE_FORM,
  MODEL_NAME_ONLY,
  NO_ACTION,
  NO_BLOB,
  NO_CUSTOM_INPUT,
  NO_FAILURE_MARK,
  NO_FIELD,
  NO_ITEM,
  NO_OUTPUT_FORM,
  NO_PART_RECORD,
  NO_SUMMARY,
  NOT_HARNESS,
  NOT_SUMMARIZED,
  NOTHING_LEFT,
  OUTPUT_RECORD_UNWRITTEN,
  type Out,
  PART_RECORD_ITEM,
  RECORD_FAULT,
  RECORD_KIND,
  REPEATED_ITEM,
  REPEATED_MARKER,
  RESPONSE_ITEM_KINDS,
  RESPONSE_ONLY,
  RESPONSE_REASONING,
  type Read,
  START_ON_LINE,
  SURPLUS_METADATA,
  TYPED_URI_IMAGE,
  UNMARKED_ACTION,
  UNSPELLED,
  URI_IMAGE,
  USAGE_ON_TURN,
  USAGE_RECORD_UNWRITTEN,
  type WalkedStep,
  ZERO_COUNT,
  ZERO_ONLY,
} from "./walk-reasons.ts";

// A holder as the rules read it: itself while its record is one the reader wrote (the schema's shape, and the
// fit `fits` names for the holder's place), else without the record, the fault noted against the copy.
function holdRecord<T extends Holder>(
  holder: T,
  kind: RecordKind,
  faults: Map<object, string>,
  fits: (record: unknown) => string | undefined = () => undefined,
): T {
  const record = extensionOf<unknown>(holder);
  const fault = record === undefined ? undefined : (recordFault(kind, record) ?? fits(record));
  if (fault === undefined) return holder;

  const held = unrecorded(holder);
  faults.set(held, fault);

  return held;
}

// Refuse the record a holder was stripped of, whole at the holder's path.
function refuseStripped(out: Out, holder: object, faults: Faults, at: readonly FieldKey[]): void {
  const fault = faults.get(holder);
  if (fault === undefined) return;

  refuseField(
    out,
    [...at, "extensions", VERBATIM_EXTENSION_NAMESPACE],
    `${RECORD_FAULT} (${fault})`,
  );
}

// A step's record fits its kind: a compaction keeps its compacted line and nothing else, a step of another kind
// its items, with a usage record on a response's alone; the items of a person's or the harness's step are one
// message, or one bare item (the tools declaration, the reasoning effort update) on the harness's step (the reader
// gives that item a bare step of the harness's; bareBesideContent holds it to a step with no content left); the
// model's are its messages, reasoning, and calls, never an output, which would read back as a step of its own.
function recordKindFault(
  step: Step,
  record: StepExtension | CompactionExtension,
): string | undefined {
  const compaction = step.compaction !== undefined && step.source === "system";
  if (compaction !== "compacted" in record) return RECORD_KIND;
  if ("compacted" in record) return undefined;
  if (step.source !== "agent" && record.usage !== undefined) return USAGE_ON_TURN;

  const kinds = record.items.map((kept) => kept.item.type);
  if (step.source === "agent") {
    return kinds.every((kind) => RESPONSE_ITEM_KINDS.includes(kind)) ? undefined : ITEM_KINDS;
  }
  if (kinds.length !== 1 || (kinds[0] !== "message" && !isBareItemKind(kinds[0]))) {
    return ITEM_KINDS;
  }
  if (kinds[0] === "message") return undefined;

  return step.source === "system" ? undefined : BARE_ITEM_PLACE;
}

// A kept bare item beside content that survives would be written beside a developer message and read back as a
// step of its own, so the record goes, judged on the content the drops leave.
export function bareBesideContent(step: Step, survivors: readonly ContentPart[]): boolean {
  const items = keptItemsOf(step);

  return items.length === 1 && isBareItemKind(items[0]?.item.type) && survivors.length > 0;
}

// A step with its own record as the rules read it: the record when the reader wrote it and it fits the step,
// else none, refused here (a step that goes whole names nothing beneath it, its own refusals dropped with it).
function heldStepRecord(
  out: Out,
  given: Step,
  at: readonly FieldKey[],
  faults: Map<object, string>,
): Step {
  const own = holdRecord(given, "step", faults);
  const stripped = faults.get(own);
  if (stripped !== undefined) {
    refuseField(
      out,
      [...at, "extensions", VERBATIM_EXTENSION_NAMESPACE],
      `${RECORD_FAULT} (${stripped})`,
    );
    return own;
  }

  const record = extensionOf<StepExtension | CompactionExtension>(own);
  const fault = record === undefined ? undefined : recordKindFault(own, record);
  if (fault === undefined) return own;

  refuseField(out, [...at, "extensions", VERBATIM_EXTENSION_NAMESPACE], fault);

  return unrecorded(own);
}

// A step as the rules read it: its own record held first (heldStepRecord), then its parts' and actions' records
// when the reader wrote them, else none, refused where the holder is checked and stands.
export function heldStep(out: Out, given: Step, at: readonly FieldKey[]): Held {
  const faults = new Map<object, string>();
  const base = heldStepRecord(out, given, at, faults);
  const items = keptItemsOf(base);
  // The reader writes a content part's record with the item it came from (a fresh part the writer is given marks
  // its block alone), and none on an output part or on an action marker.
  const parts = <T extends ContentPart>(list: readonly T[], inOutput: boolean) =>
    list.map((part) =>
      holdRecord(part, "part", faults, (record) => {
        if (inOutput || part.type === "action") return NO_PART_RECORD;

        const { item, injected } = record as PartExtension;

        return item === undefined && injected === undefined ? PART_RECORD_ITEM : undefined;
      }),
    );
  // A call's record names the kept call item it renders from; one naming another kind of item, or none, is not
  // the reader's, and one naming an item an earlier call's record named would write the item twice; the record
  // requires the index, so either goes whole.
  const named = new Set<number>();
  const actions = base.actions?.map((action) =>
    holdRecord(
      action.output === undefined ? action : { ...action, output: parts(action.output, true) },
      "action",
      faults,
      (record) => {
        const index = (record as ActionExtension).item;
        if (!isCallKind(items[index]?.item.type)) return CALL_INDEX;
        if (named.has(index)) return REPEATED_ITEM;

        named.add(index);

        return undefined;
      },
    ),
  );

  return {
    step: {
      ...base,
      ...(base.content === undefined ? {} : { content: parts(base.content, false) }),
      ...(actions === undefined ? {} : { actions }),
    },
    faults,
  };
}

// The bytes an image carried this way reads back with: its blob's, a base64 data URL's own, none by another URL.
function carriedBytes(carriage: ImageCarriage, blobs: Blobs): Uint8Array | undefined {
  if (carriage.by === "blob") return blobs.get(carriage.digest);

  return carriage.by === "data" ? carriage.bytes : undefined;
}

// An image is carried as the writer carries it (`imageCarriage`): by its blob, whose bytes the document must
// hold and whose size the reader gives back, under a media type the data URL gives back as given, with no URL
// beside the digest; by a data URL, whose own media type the reader gives back with the size of its bytes when it
// is base64 and no size otherwise, so a type that differs refuses the part (ATIF requires the type) and a size
// that differs is refused by path; by any other URL alone, read back as image/*, so a typed one refuses the part
// and a size has no place. A source JSON would spell otherwise refuses the part, which cannot stand without it.
function imageWhole(
  part: MediaPart,
  carriage: ImageCarriage,
  bytes: Uint8Array | undefined,
): string | undefined {
  const { media_type, digest, uri } = part.source;
  if (![media_type, digest, uri].every(isSpelled)) return `the source ${UNSPELLED}`;
  if (carriage.by !== "blob") {
    if (media_type === carriage.media) return undefined;

    return carriage.by === "data" ? DATA_IMAGE_TYPE : TYPED_URI_IMAGE;
  }
  // The blob goes into a data URL under the type as given, read back by the one decoder.
  if (!mediaTypeCarried(media_type)) return MEDIA_TYPE_FORM;

  return bytes === undefined ? NO_BLOB : undefined;
}

function checkImage(out: Out, part: MediaPart, at: readonly FieldKey[], read: Read): boolean {
  const { size_bytes, uri } = part.source;
  const carriage = imageCarriage(part.source);
  const bytes = carriedBytes(carriage, read.blobs);
  const whole = imageWhole(part, carriage, bytes);
  if (whole !== undefined) {
    refuseField(out, at, whole);
    return false;
  }

  refuseStripped(out, part, read.faults, at);
  refuseKeys(out, part, KEPT.image, at, NO_FIELD);
  refuseKeys(out, part.source, KEPT.imageSource, [...at, "source"], NO_FIELD);
  refuseNamespaces(out, part, at);
  const source = [...at, "source"];
  if (carriage.by === "blob" && uri !== undefined) refuseField(out, [...source, "uri"], BLOB_IMAGE);
  if (size_bytes === undefined) return true;

  if (bytes === undefined) refuseField(out, [...source, "size_bytes"], URI_IMAGE);
  else if (size_bytes !== bytes.byteLength) {
    refuseField(
      out,
      [...source, "size_bytes"],
      carriage.by === "blob" ? BLOB_IMAGE_SIZE : DATA_IMAGE_SIZE,
    );
  }

  return true;
}

// A reasoning item spells its text by its lists, so a part naming none, or a text JSON would spell otherwise,
// goes whole; its signature goes by path when JSON would spell it otherwise.
function checkReasoning(
  out: Out,
  part: ContentPart & { type: "reasoning" },
  at: readonly FieldKey[],
  read: Read,
): boolean {
  const { text, signature, summarized } = part.reasoning;
  if (text === undefined) {
    refuseField(out, at, EMPTY_REASONING);
    return false;
  }
  if (!isSpelled(text)) {
    refuseField(out, at, `the text ${UNSPELLED}`);
    return false;
  }

  refuseStripped(out, part, read.faults, at);
  refuseNamespaces(out, part, at);
  refuseKeys(out, part, KEPT.reasoning, at, NO_FIELD);
  refuseKeys(out, part.reasoning, KEPT.reasoningContent, [...at, "reasoning"], NO_FIELD);
  if (summarized === false) refuseField(out, [...at, "reasoning", "summarized"], NOT_SUMMARIZED);
  if (!isSpelled(signature))
    refuseField(out, [...at, "reasoning", "signature"], `the signature ${UNSPELLED}`);

  return true;
}

// A text or an image is a message part anywhere; a reasoning part or an action marker is an item of a response;
// a data part, and any other media, has no item. A text JSON would spell otherwise takes its part. The reason a
// part goes whole by its kind and place, or nothing when it may stand.
function partWhole(part: ContentPart, step: Step, inOutput: boolean): string | undefined {
  if (part.type === "image") return undefined;
  if (part.type === "text") return isSpelled(part.text) ? undefined : `the text ${UNSPELLED}`;
  if (inOutput) return NO_OUTPUT_FORM;
  if (part.type === "reasoning") return step.source === "agent" ? undefined : RESPONSE_REASONING;
  if (part.type === "action") {
    const named = (step.actions ?? []).some((action) => action.action_id === part.action_id);

    return named ? undefined : NO_ACTION;
  }

  return `a ${part.type} part ${NO_ITEM}`;
}

// A part goes whole by its kind and place, by its image's carriage, or by its reasoning's lists, with nothing
// under it named; one that stands is held to its record, its keys, and its namespaces. Whether the part
// survives: false when it is refused whole, so a rule on what is left can tell.
function checkPart(
  out: Out,
  part: ContentPart,
  read: Read,
  at: readonly FieldKey[],
  inOutput: boolean,
): boolean {
  const whole = partWhole(part, read.step, inOutput);
  if (whole !== undefined) {
    refuseField(out, at, whole);
    return false;
  }
  if (part.type === "image") return checkImage(out, part, at, read);
  if (part.type === "reasoning") return checkReasoning(out, part, at, read);

  refuseStripped(out, part, read.faults, at);
  refuseKeys(out, part, part.type === "text" ? KEPT.text : KEPT.marker, at, NO_FIELD);
  refuseNamespaces(out, part, at);

  return true;
}

/** A standing step's assignments (assignmentsOf), with the content index of each part judged. */
interface StepAssignments {
  readonly own: Assignments;
  readonly indexOf: ReadonlyMap<ContentPart, number>;
}

// The calls the custom rules alone take whole: gone with them judged, standing without.
function customOnlyCalls(step: Step): Set<number> {
  const without = callFates(step, false);

  return new Set([...callFates(step).keys()].filter((call) => !without.has(call)));
}

// The assignments of a standing step: judged on the parts the drops leave (survivors less byText, the mismarked as
// their marks' drop leaves them) and the calls that stand, each judged part under its content index. A call the
// custom rules alone took stands with its marker while it is in `unsettled` (the shift reads it before those
// rules, since a shifted call renders as a fresh function_call that carries its arguments whole), and is gone
// otherwise.
function stepAssignments(
  entry: WalkedStep,
  stepAt: readonly FieldKey[],
  unsettled: ReadonlySet<number>,
): StepAssignments {
  const { step, survivors, byText, mismarked, rules } = entry;
  const content = step.content ?? [];
  const actions = step.actions ?? [];
  const gone = new Set(rules.map((field) => field.path));
  const byRules = (j: number) =>
    gone.has(fieldPath(...stepAt, "actions")) || gone.has(fieldPath(...stepAt, "actions", j));
  const custom = unsettled;
  const standing = actions.flatMap((_action, j) => (custom.has(j) || !byRules(j) ? [j] : []));
  const callOf = (part: ContentPart) =>
    part.type === "action"
      ? actions.findIndex((action) => action.action_id === part.action_id)
      : -1;
  // Judged by position, never by identity (an edit may place one part object twice): the survivors stand in
  // content order, each taken at the position it stands at, a copy per position so the plan tells them apart.
  let next = 0;
  const judged = content.flatMap((part, index): [ContentPart, number][] => {
    if (survivors[next] !== part) return custom.has(callOf(part)) ? [[{ ...part }, index]] : [];

    next += 1;
    if (byText.includes(index)) return [];

    return [[mismarked.includes(index) ? withoutRecordKey(part, "injected") : { ...part }, index]];
  });

  return {
    own: assignmentsOf(
      step,
      judged.map(([part]) => part),
      standing,
    ),
    indexOf: new Map(judged),
  };
}

// A kept call's index naming an item past one the drops leave unexpressed (the shift) takes the call's record:
// the call is read without it, a fresh function_call carrying its arguments whole, and the step's own rules run
// again. The shift is a fixed point over the custom rules: the calls they alone took are settled in order, each
// read with the earlier ones gone and itself and the later ones standing (an earlier one gone may shift it; a
// later one cannot), so it shifts and renders anew or is gone; with every one settled, the calls past their items
// shift. The marking runs until no reading shifts a call, so the admission finds none. Whether any record went.
export function dropShiftedRecords(entry: WalkedStep, stepAt: readonly FieldKey[]): boolean {
  const custom =
    entry.step.source === "agent" ? [...customOnlyCalls(entry.step)].toSorted((a, b) => a - b) : [];
  const shifted = custom
    .map((_call, k) => k)
    .concat(custom.length)
    .map((k) => stepAssignments(entry, stepAt, new Set(custom.slice(k))).own.shifted)
    .find((own) => own.length > 0);
  if (shifted === undefined) return false;

  const own = { shifted };
  for (const j of own.shifted) {
    refuseWhole(
      entry.held,
      [...stepAt, "actions", j, "extensions", VERBATIM_EXTENSION_NAMESPACE],
      ITEM_SHIFT,
    );
  }
  const actions = (entry.step.actions ?? []).map((action, j) =>
    own.shifted.includes(j) ? unrecorded(action) : action,
  );
  entry.read = { ...entry.read, step: { ...entry.step, actions } };
  entry.step = entry.read.step;
  entry.rules = [];
  Object.assign(entry, checkStep(entry.rules, entry.read, stepAt));

  return true;
}

// The paths the assignments name on a standing step once the marking settled them (no call's record shifts any
// more): each misplaced index, and each kept item no slot expresses by its path, the record whole when none is.
export function admitAssignments(
  entry: WalkedStep,
  stepAt: readonly FieldKey[],
): { readonly fields: Out; readonly whole: FieldKey[][] } {
  const { own, indexOf } = stepAssignments(entry, stepAt, new Set());
  const content = entry.step.content ?? [];
  const fields: Out = [];
  const record = [...stepAt, "extensions", VERBATIM_EXTENSION_NAMESPACE];
  for (const part of own.misplaced) {
    const index = indexOf.get(part) ?? content.indexOf(part);
    refuseField(
      fields,
      [...stepAt, "content", index, "extensions", VERBATIM_EXTENSION_NAMESPACE, "item"],
      ITEM_INDEX,
    );
  }
  // Every kept item unexpressed: the record goes whole, since the emptied list would leave a record without
  // its items, which is no record of the reader's.
  const items = keptItemsOf(entry.step);
  if (items.length > 0 && own.unexpressed.length === items.length) {
    refuseWhole(fields, record, UNEXPRESSED_ITEM);

    return { fields, whole: [record] };
  }
  for (const k of own.unexpressed) refuseField(fields, [...record, "items", k], UNEXPRESSED_ITEM);

  return { fields, whole: [] };
}

// The reader derives `errored` from a one-text output's exit line and from nothing else; the output it reads is
// the one that survives the drop of the parts a tool output has no form for.
function erroredByOutput(parts: readonly ContentPart[]): boolean {
  const [only] = parts;

  return parts.length === 1 && only?.type === "text" && exitedNonZero(only.text);
}

// Whether the action is a call retained from a custom_tool_call item, which carries its input text and nothing
// else as its arguments.
function retainedCustom(action: Action, step: Step): boolean {
  const index = extensionOf<ActionExtension>(action)?.item;
  const kept = index === undefined ? undefined : keptItemsOf(step)[index];

  return kept?.item.type === "custom_tool_call";
}

// A retained custom call whose input is no string goes whole, with its marker: the item has nothing of it to
// carry, and the writer would put an empty input in its place.
// A retained custom call's input is one string JSON spells as given; a call with none, or one JSON would spell
// otherwise, goes whole on the pass that would have dropped the leaf.
function customInputGone(action: Action, step: Step): boolean {
  const input = action.arguments?.input;

  return retainedCustom(action, step) && (typeof input !== "string" || !isSpelled(input));
}

function checkCustomArguments(out: Out, action: Action, step: Step, at: readonly FieldKey[]): void {
  if (!retainedCustom(action, step)) return;

  for (const key of Object.keys(action.arguments ?? {})) {
    if (key !== "input") refuseField(out, [...at, "arguments", key], CUSTOM_INPUT);
  }
}

// The output and the errored flag are judged on the output parts the drops leave, the output the reader will
// read: an output none of whose parts survive is none (the empty list left goes whole with them), so an end has
// no line to carry it and a retained output item no line to ride on; a false flag reads back as none, a true one
// the output does not say has no mark; an empty arguments object is the call item's text for none. Whether the
// call writes an output line.
function checkAction(out: Out, action: Action, read: Read, at: readonly FieldKey[]): boolean {
  refuseKeys(out, action, KEPT.action, at, NO_FIELD);
  refuseNamespaces(out, action, at);
  refuseStripped(out, action, read.faults, at);
  checkCustomArguments(out, action, read.step, at);
  if (action.arguments !== undefined && Object.keys(action.arguments).length === 0) {
    refuseField(out, [...at, "arguments"], EMPTY_ARGUMENTS);
  }
  const left = (action.output ?? []).filter((part, index) =>
    checkPart(out, part, read, [...at, "output", index], true),
  );
  // An output given as an empty list is an answer: an output item with no parts, read back as the empty list.
  const answered = action.output !== undefined && (action.output.length === 0 || left.length > 0);
  if (!answered && action.end_time !== undefined) {
    refuseField(out, [...at, "end_time"], END_WITHOUT_OUTPUT);
  }
  if (!answered && extensionOf<ActionExtension>(action)?.output !== undefined) {
    const record = [...at, "extensions", VERBATIM_EXTENSION_NAMESPACE, "output"];
    refuseField(out, record, OUTPUT_RECORD_UNWRITTEN);
  }
  const failed = erroredByOutput(left);
  if (action.errored === true && !failed) refuseField(out, [...at, "errored"], NO_FAILURE_MARK);
  if (action.errored === false) {
    refuseField(out, [...at, "errored"], failed ? FAILED_BY_OUTPUT : FALSE_FLAG);
  }

  return answered;
}

// The kept reasoning item a reasoning part renders from, when it names one.
function keptReasoningOf(step: Step, part: ContentPart): number | undefined {
  const index = part.type === "reasoning" ? extensionOf<PartExtension>(part)?.item : undefined;

  return index !== undefined && keptItemsOf(step)[index]?.item.type === "reasoning"
    ? index
    : undefined;
}

/** The lines a step writes, as its times fall on them: the own time of the first and the last, and how many. */
interface LineEnds {
  readonly first: string | undefined;
  readonly last: string | undefined;
  readonly count: number;
}

// The lines a step writes, as the plan has them: its items, the usage record when the metrics survive, then an
// output per surviving call whose output survives. A call item carries its action's start and an output its
// action's end; every other line takes the step's time at its place.
export function lineEnds(reduced: Step): LineEnds {
  const plan = planItems(reduced);
  const times = [
    ...plan.items.map(slotTime),
    ...(reduced.source === "agent" && reduced.metrics !== undefined ? [undefined] : []),
    ...plan.outputs.map(slotTime),
  ];

  return { first: times[0], last: times.at(-1), count: times.length };
}

// The step's start is its first line's time and its end its last line's: a first line that carries a call's
// start loses a start that differs, a last line that carries a call's time loses an end that differs, and a
// one-line step carries its start, so an end that differs from it has no line.
export function checkLineTimes(
  out: Out,
  step: Step,
  at: readonly FieldKey[],
  ends: LineEnds,
): void {
  const { start_time: start, end_time: end } = step;
  if (start !== undefined && ends.first !== undefined && ends.first !== start) {
    refuseField(out, [...at, "start_time"], START_ON_LINE);
  }
  if (end === undefined) return;

  const carries = ends.count === 1 ? (ends.first ?? start ?? end) : (ends.last ?? end);
  if (carries !== end) refuseField(out, [...at, "end_time"], END_ON_LINE);
}

// A checkpoint is one compacted line: the summary (checkpointWhole holds the step to one), and nothing the step
// carries beside it; its times are judged with every other step's (checkTimes).
function checkCheckpoint(out: Out, step: Step, at: readonly FieldKey[]): void {
  for (const key of ["content", "actions", "metrics"] as const) {
    if (step[key] !== undefined) refuseField(out, [...at, key], COMPACTED_ONLY);
  }
  if (step.model !== undefined) refuseField(out, [...at, "model"], RESPONSE_ONLY);
  refuseKeys(out, step.compaction ?? {}, KEPT.compaction, [...at, "compaction"], COMPACTED_ONLY);
  refuseNamespaces(out, step.compaction ?? {}, [...at, "compaction"]);
  const payload = extensionOf<CompactionExtension>(step)?.compacted.payload;
  const entries = payload?.replacement_history_metadata ?? [];
  for (let j = payload?.replacement_history.length ?? 0; j < entries.length; j += 1) {
    const entry = ["extensions", VERBATIM_EXTENSION_NAMESPACE, "compacted", "payload"];
    refuseField(out, [...at, ...entry, "replacement_history_metadata", j], SURPLUS_METADATA);
  }
}

// A person's or the harness's step: a response alone writes a usage record, so only a response holds metrics
// and a model, and only a response holds call items, whose markers go with the actions.
function checkTurnStep(out: Out, step: Step, at: readonly FieldKey[]): void {
  if (step.actions !== undefined) {
    refuseField(out, [...at, "actions"], CALL_ONLY);
    for (const [index, part] of (step.content ?? []).entries()) {
      if (part.type === "action") refuseField(out, [...at, "content", index], CALL_ONLY);
    }
  }
  for (const key of ["model", "metrics"] as const) {
    if (step[key] !== undefined) refuseField(out, [...at, key], RESPONSE_ONLY);
  }
}

// A count the usage record spells as given: present, and no negative zero, which JSON spells as 0. The record
// always writes both counts, so one it lacks or would spell otherwise takes the record whole in one pass, where
// the shared leaf check alone would leave a record the next pass refuses.
function counted(value: number | undefined): boolean {
  return value !== undefined && isSpelled(value);
}

// Whether a usage record would carry the metrics once the drops are made: an input and an output count.
function metricsCarried(metrics: StepMetrics): boolean {
  return counted(metrics.input_tokens) && counted(metrics.output_tokens);
}

// Why a record that is not carried goes whole: nothing of it has a field, only zero counts, or a count missing.
function wholeMetrics(metrics: StepMetrics): string {
  const zeroes: readonly string[] = CACHE_COUNTS;
  const kept: readonly string[] = KEPT.metrics;
  const anything = Object.entries(metrics).some(([key, value]) =>
    key === "extensions"
      ? metrics.extensions?.[VERBATIM_EXTENSION_NAMESPACE] !== undefined
      : kept.includes(key) && !(zeroes.includes(key) && value === 0),
  );
  if (allRefused(metrics, KEPT.metrics)) return ALL_REFUSED;

  return anything ? COUNTS_MISSING : ZERO_ONLY;
}

// A response's model and metrics: a model without metrics has no line to sit on; a record goes whole when the
// usage record would not carry it (nothing in it has a field, zero counts alone, a count the record always writes
// missing), else its keys outside the tables and each zero count; a model name JSON would spell otherwise takes
// the model, which the usage record cannot name without it.
function checkResponse(out: Out, step: Step, at: readonly FieldKey[]): void {
  // The model sits on the usage record, so it needs metrics that survive the drop.
  const metricsLeft = step.metrics !== undefined && metricsCarried(step.metrics);
  if (step.model !== undefined && !metricsLeft) {
    refuseField(out, [...at, "model"], RESPONSE_ONLY);
  } else if (step.model !== undefined && allRefused(step.model, KEPT.stepModel)) {
    refuseField(out, [...at, "model"], ALL_REFUSED);
  } else if (step.model !== undefined && !isSpelled(step.model.name)) {
    refuseField(out, [...at, "model"], `the name ${UNSPELLED}`);
  } else if (step.model !== undefined) {
    refuseKeys(out, step.model, KEPT.stepModel, [...at, "model"], MODEL_NAME_ONLY);
    refuseNamespaces(out, step.model, [...at, "model"]);
  }
  // The retained usage record rides on the usage line, so with none to write it goes by its path.
  if (!metricsLeft && extensionOf<StepExtension>(step)?.usage !== undefined) {
    const usage = [...at, "extensions", VERBATIM_EXTENSION_NAMESPACE, "usage"];
    refuseField(out, usage, USAGE_RECORD_UNWRITTEN);
  }
  if (step.metrics === undefined) return;

  if (!metricsLeft) {
    refuseField(out, [...at, "metrics"], wholeMetrics(step.metrics));
    return;
  }

  refuseKeys(out, step.metrics, KEPT.metrics, [...at, "metrics"], NO_FIELD);
  refuseNamespaces(out, step.metrics, [...at, "metrics"]);
  for (const count of CACHE_COUNTS) {
    if (step.metrics[count] === 0) refuseField(out, [...at, "metrics", count], ZERO_COUNT);
  }
}

/** How a response's calls fare: the calls that go whole by index, with why. */
type CallFates = ReadonlyMap<number, string>;

// A call goes whole, with its markers, when it is a retained custom call with no string input, when its id or
// name JSON would spell otherwise (the call item cannot stand without them), when no marker names it (the reader
// gives every call a marker, in its place), or when its first marker sits before an earlier call's (the reader
// places the calls in their markers' order); a marker naming no call, or a second for one, is checkParts's own.
function callFates(step: Step, custom = true): CallFates {
  const actions = step.actions ?? [];
  const calls = new Map<number, string>();
  const seen = new Set<number>();
  // The first marker of each call, in content order, with the call's index among the actions.
  const named = (step.content ?? []).flatMap((part) => {
    const call =
      part.type === "action"
        ? actions.findIndex((action) => action.action_id === part.action_id)
        : -1;
    if (call === -1 || seen.has(call)) return [];

    seen.add(call);

    return [call];
  });
  const whole = (call: number, action: Action): string | undefined => {
    if (![action.action_id, action.name].every(isSpelled)) return `the id or name ${UNSPELLED}`;
    if (custom && customInputGone(action, step)) return NO_CUSTOM_INPUT;

    return seen.has(call) ? undefined : UNMARKED_ACTION;
  };
  let last = -1;
  for (const call of named) {
    const reason = whole(call, actions[call] as Action);
    if (reason !== undefined) calls.set(call, reason);
    else if (call < last) calls.set(call, MARKER_ORDER);
    else last = call;
  }
  for (const [call, action] of actions.entries()) {
    if (seen.has(call)) continue;

    calls.set(call, whole(call, action) ?? UNMARKED_ACTION);
  }

  return calls;
}

// The reason a marker goes with its call: the call's own, said of the marker.
function markerReason(callReason: string): string {
  return callReason === MARKER_ORDER ? MARKER_ORDER : CALL_GONE;
}

/** What checkParts has seen of a step's content: the calls marked and the kept items a reasoning part named. */
interface PartsSeen {
  readonly actions: readonly Action[];
  readonly named: Set<string>;
  readonly reasoned: Set<number>;
}

// Why a part goes whole before its own rules: its call goes whole (every marker of it goes with it), a second
// marker names one call (each marker writes the call's item), a second reasoning part names one kept item (the
// item would be written twice).
function partGone(
  step: Step,
  part: ContentPart,
  fates: CallFates,
  seen: PartsSeen,
): string | undefined {
  if (part.type === "action") {
    const call = seen.actions.findIndex((action) => action.action_id === part.action_id);
    const gone = fates.get(call);
    if (gone !== undefined) return markerReason(gone);

    return seen.named.has(part.action_id) ? REPEATED_MARKER : undefined;
  }
  const kept = keptReasoningOf(step, part);

  return kept !== undefined && seen.reasoned.has(kept) ? REPEATED_ITEM : undefined;
}

// A step's parts: a person's markers go with the step's calls (checkTurnStep names them), and each other part goes
// by partGone or is held to its own rules. Returns the parts that survive.
function checkParts(
  out: Out,
  read: Read,
  at: readonly FieldKey[],
  fates: CallFates,
  callsGo: boolean,
): ContentPart[] {
  const { step } = read;
  const seen: PartsSeen = { actions: step.actions ?? [], named: new Set(), reasoned: new Set() };
  const survivors: ContentPart[] = [];
  for (const [index, part] of (step.content ?? []).entries()) {
    const partAt = [...at, "content", index];
    if (part.type === "action" && callsGo) continue;

    const gone = partGone(step, part, fates, seen);
    if (gone !== undefined) {
      refuseField(out, partAt, gone);
      continue;
    }
    if (!checkPart(out, part, read, partAt, false)) continue;

    if (part.type === "action") seen.named.add(part.action_id);
    const kept = keptReasoningOf(step, part);
    if (kept !== undefined) seen.reasoned.add(kept);
    survivors.push(part);
  }

  return survivors;
}

/** What a step's own rules leave of it: the parts that survive, and the calls whose output line is written. */
interface Checked {
  readonly survivors: ContentPart[];
  readonly answered: Action[];
}

// A step's parts and actions: a person's calls go whole (checkTurnStep names them), a response's call that goes
// whole is named once, with its markers, and a list none of whose elements would survive goes whole, since the
// empty list left behind reads back as none. The times the step's lines carry are judged once every drop is
// settled (checkTimes).
function checkCalls(out: Out, read: Read, at: readonly FieldKey[]): Checked {
  const { step } = read;
  const callsGo = step.source !== "agent" && step.actions !== undefined;
  const fates = callsGo ? new Map<number, string>() : callFates(step);
  const own: Out = [];
  const survivors = checkParts(own, read, at, fates, callsGo);
  if ((step.content ?? []).length > 0 && survivors.length === 0) {
    refuseField(out, [...at, "content"], NOTHING_LEFT);
  } else {
    out.push(...own);
  }
  const answered = callsGo ? [] : checkActions(out, read, at, fates);

  return { survivors, answered };
}

// A response's actions: a list none of whose calls would survive goes whole, else each call that goes whole is
// named once and each that stays is held to its own rules. Returns the calls whose output line is written.
function checkActions(out: Out, read: Read, at: readonly FieldKey[], fates: CallFates): Action[] {
  const actions = read.step.actions ?? [];
  if (actions.length > 0 && fates.size === actions.length) {
    refuseField(out, [...at, "actions"], NOTHING_LEFT);
    return [];
  }

  return actions.filter((action, index) => {
    const gone = fates.get(index);
    if (gone === undefined) return checkAction(out, action, read, [...at, "actions", index]);

    refuseField(out, [...at, "actions", index], gone);

    return false;
  });
}

// A checkpoint is the harness's step; a compaction on a person's or the model's step is refused by itself, and
// the step is held to its own kind's rules besides, since that is what it is once the compaction is dropped. An
// empty content or actions list reads back as none, so an explicit one goes by its path.
// Returns what survives the drops, for the rules judged on what is left.
export function checkStep(out: Out, read: Read, at: readonly FieldKey[]): Checked {
  const { step } = read;
  refuseKeys(out, step, KEPT.step, at, NO_FIELD);
  refuseNamespaces(out, step, at);
  if (step.compaction !== undefined && step.source === "system") {
    checkCheckpoint(out, step, at);
    return { survivors: [], answered: [] };
  }

  if (step.compaction !== undefined) refuseField(out, [...at, "compaction"], NOT_HARNESS);
  if (step.content?.length === 0) refuseField(out, [...at, "content"], EMPTY_LIST);
  if (step.source === "agent" && step.actions?.length === 0) {
    refuseField(out, [...at, "actions"], EMPTY_LIST);
  }
  if (step.source === "agent") checkResponse(out, step, at);
  else checkTurnStep(out, step, at);

  return checkCalls(out, read, at);
}

// A checkpoint goes whole when it names no summary, or one JSON would spell otherwise: the compacted line holds
// the message, and an empty one would stand in.
export function checkpointWhole(step: Step): string | undefined {
  if (step.compaction === undefined || step.source !== "system") return undefined;

  const { summary } = step.compaction;
  if (summary === undefined) return NO_SUMMARY;

  return isSpelled(summary) ? undefined : `the summary ${UNSPELLED}`;
}

// Codex tells two responses apart by the usage record or the output between them: a response that would write
// neither (no metrics that survive, no call whose output survives), followed on the document the drops leave by
// another response, would read back as part of it, so it goes whole.
export function apart(entry: WalkedStep, next: WalkedStep | undefined): boolean {
  const { step } = entry;
  if (step.source !== "agent" || next?.step.source !== "agent") return false;

  const counted = step.metrics !== undefined && metricsCarried(step.metrics);

  return !counted && entry.answered.length === 0;
}

// The source a step reads back with, as the reader derives it from the role the step is written with and its
// text: the model's by role; the developer's is the harness's; a user item is the harness's while its line
// retains no source and every part is a block by its opening or the base text, else the person's. A step that
// would read back as the other side's goes whole, since the rollout marks no author beside the role.
export function readBackSource(
  step: Step,
  survivors: readonly ContentPart[],
  baseText: string | undefined,
): StepSource {
  if (step.compaction !== undefined && step.source === "system") return "system";

  // The role follows the parts the drops leave, as the writer sees them.
  const role = messageRole({ ...step, content: survivors });
  if (role === "assistant") return "agent";
  if (role === "developer") return "system";

  const kept = keptItemsOf(step).find((own) => own.item.type === "message");
  if (kept?.line.metadata?.retained_source !== undefined) return "user";

  const inputs = inputTexts({ ...step, content: survivors });
  const blocks = survivors.every(
    (part) =>
      part.type === "text" &&
      inputs.has(part) &&
      blockKind({ assistant: false, retained: false, text: part.text, baseText }) !== undefined,
  );

  return survivors.length > 0 && blocks ? "system" : "user";
}

// The surviving parts of a step that would read back as the base part without being it, by their content index:
// a text the reader derives a mark from (derivable) that is the base text.
export function baseByText(
  step: Step,
  left: readonly (readonly [ContentPart, number])[],
  baseText: string | undefined,
): number[] {
  if (step.source === "agent" || baseText === undefined) return [];

  const inputs = inputTexts({ ...step, content: left.map(([part]) => part) });

  return left.flatMap(([part, index]) =>
    part.type === "text" && !marked(part) && derivable(step, part, inputs) && part.text === baseText
      ? [index]
      : [],
  );
}

export function injectedKindOf(part: ContentPart): string | undefined {
  return extensionOf<PartExtension>(part)?.injected?.kind;
}

export function marked(part: ContentPart): boolean {
  return injectedKindOf(part) === BASE_INSTRUCTIONS;
}

// Whether the reader gives a part's injected mark back, which it derives from the text alone: on a text it
// derives a mark from (derivable), the base mark when the text is the base text the file carries, another block's
// mark when the text opens that block.
export function markGivenBack(
  step: Step,
  part: ContentPart,
  text: string | undefined,
  inputs: ReadonlySet<ContentPart>,
): boolean {
  const kind = injectedKindOf(part);
  if (kind === undefined || part.type !== "text" || !derivable(step, part, inputs)) return false;
  if (kind === BASE_INSTRUCTIONS) return part.text === text;

  return (
    blockKind({ assistant: false, retained: false, text: part.text, baseText: undefined }) === kind
  );
}

// Whether the reader derives a mark (a block's, or the base) from a part's text: the shared admission
// (blockEligible) over the part as the document holds it (blockCandidate).
export function derivable(
  step: Step,
  part: ContentPart,
  inputs: ReadonlySet<ContentPart>,
): boolean {
  return blockEligible(blockCandidate(step, part, inputs));
}

// The base part among the marked parts the writer can write as the base.
export function basePartOf(parts: readonly ContentPart[]): ContentPart | undefined {
  return parts.find(marked);
}

// The base text the written session_meta carries, as the reader will read it: the first surviving base part's
// text, else the mirror.
export function writtenBaseText(
  root: TrajectoryWithSteps,
  survivors: readonly ContentPart[],
): string | undefined {
  const part = basePartOf(survivors);

  return part?.type === "text" ? part.text : root.trajectory.agent.system_instructions;
}
