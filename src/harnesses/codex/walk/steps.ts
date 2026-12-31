// The codex walk over a step: its retained records (held to the shape the reader wrote, else set aside), its parts
// and images, its calls and their outputs, its line times, its usage, and the response and turn rules, ending in
// `checkStep` and the source and base-part rules that read a step back; the agent, the kept rollout, the ids, the
// header, and the admission that ties the passes together stay in walk.ts.

import type { Blobs } from "../../../atif/document/blobs.ts";
import type {
  Action,
  ContentPart,
  MediaPart,
  OutputContentPart,
  ReasoningPart,
  Step,
  StepMetrics,
  StepSource,
  TextPart,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../atif/document/records.ts";
import type { JsonObject } from "../../../shared/json.ts";
import { type FieldKey, fieldPath } from "../../contract/walk/paths.ts";
import {
  allRefused,
  heldRecord,
  judgedRecord,
  knownRecord,
  type NamespaceOwner,
  refuseField,
  refuseReadBack,
  refuseRetained,
  refuseWhole,
  type Unrecorded,
  withoutRecord,
} from "../../contract/walk/walk.ts";
import { BASE_INSTRUCTIONS, blockEligible, blockKind } from "../harness/blocks.ts";
import { spellingOf } from "../harness/end-state.ts";
import type {
  ActionExtension,
  CompactionExtension,
  KeptItem,
  PartExtension,
  StepExtension,
} from "../harness/records.ts";
import {
  type Assignments,
  assignmentsOf,
  blockCandidate,
  ITEM_INDEX,
  ITEM_SHIFT,
  keptItemsOf,
  UNEXPRESSED_ITEM,
  withoutRecordKey,
} from "../session/assignments.ts";
import {
  type AdmittedAction,
  type AdmittedCarriage,
  type AdmittedImage,
  type AdmittedMessagePart,
  type AdmittedStep,
  type ItemPart,
  inputTexts,
  isCallKind,
  type MessagePart,
  messageRole,
  planItems,
  type Retained,
  slotTime,
} from "../store/plan.ts";
import { actionFault, type RecordKind, recordFault } from "../store/record-schema.ts";
import {
  actionKeysOf,
  actionRuleOf,
  exitedNonZero,
  extensionOf,
  idWrittenFromAction,
  imageCarriage,
  isSpelled,
  kindOf,
  mediaTypeCarried,
  pairKeyOf,
  searchOutputReading,
  stampedByCodex,
} from "../store/util.ts";
import {
  ACTION_KEYS_ONLY,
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
  DUPLICATE_ITEM_ID,
  EMPTY_ARGUMENTS,
  EMPTY_LIST,
  EMPTY_REASONING,
  END_ON_LINE,
  END_WITHOUT_OUTPUT,
  FAILED_BY_OUTPUT,
  FALSE_FLAG,
  type Faults,
  FIXED_CALL_NAME,
  type Held,
  type IdCensus,
  ITEM_KINDS,
  KEPT,
  MARKER_ORDER,
  MEDIA_TYPE_FORM,
  MODEL_NAME_ONLY,
  NO_ACTION,
  NO_BLOB,
  NO_CALL_ID_OUTPUT,
  NO_CUSTOM_INPUT,
  NO_EXEC_ACTION,
  NO_FAILURE_MARK,
  NO_FIELD,
  NO_ITEM,
  NO_LAST_STATUS,
  NO_OUTPUT_FORM,
  NO_PART_RECORD,
  NO_SUMMARY,
  NOT_HARNESS,
  NOT_SUMMARIZED,
  NOTHING_LEFT,
  OUTPUT_KIND,
  OUTPUT_RECORD_UNWRITTEN,
  type Out,
  PART_RECORD_ITEM,
  RECORD_FAULT,
  RECORD_KIND,
  RECORD_LINE_UNSTAMPED,
  REPEATED_ITEM,
  REPEATED_MARKER,
  RESPONSE_ONLY,
  RESPONSE_REASONING,
  type Read,
  SEARCH_OUTPUT_UNPAIRED,
  START_ON_LINE,
  STOP_ON_RESPONSE,
  type StepWalk,
  SURPLUS_METADATA,
  type Survivor,
  TYPED_URI_IMAGE,
  UNSPELLED,
  URI_IMAGE,
  USAGE_ON_TURN,
  USAGE_RECORD_UNWRITTEN,
  WEB_SEARCH_ACTION,
  WEB_SEARCH_OUTPUT,
  ZERO_COUNT,
  ZERO_ONLY,
} from "./reasons.ts";

// The record a holder keeps is the whole payload under verbatim's namespace (the shared namespace rule).
const NAMESPACE_RECORD = { at: "namespace" } as const;

// A holder as the rules read it: itself while its record is one the reader wrote (the schema's shape, and the
// fit `fits` names for the holder's place), else without the record, the fault noted against the copy and
// refused where the holder is checked and stands (refuseStripped).
function holdRecord<T extends NamespaceOwner>(
  holder: T,
  at: readonly FieldKey[],
  kind: RecordKind,
  faults: Map<object, string>,
  fits: (record: unknown) => string | undefined = () => undefined,
): T | Unrecorded<T> {
  const judged = judgedRecord(holder, at, {
    ...NAMESPACE_RECORD,
    held: (record) => {
      const fault = recordFault(kind, record) ?? fits(record);

      return fault === undefined
        ? { kind: "record", record }
        : { kind: "fault", fault: `${RECORD_FAULT} (${fault})` };
    },
  });
  if (judged.kind !== "refused") return holder;

  faults.set(judged.holder, judged.fault);

  return judged.holder;
}

// Refuse the record a holder was stripped of, whole at the holder's namespace.
function refuseStripped(out: Out, holder: object, faults: Faults, at: readonly FieldKey[]): void {
  const fault = faults.get(holder);
  if (fault !== undefined) refuseRetained(out, at, NAMESPACE_RECORD, fault);
}

// A step's record fits its kind: a compaction keeps its compacted line and nothing else, a step of another kind
// its items, with a usage record on a response's alone; the items of a person's or the harness's step are one
// message, or one harness control (ITEM_KINDS) on the harness's step (the reader gives that item a bare step of the
// harness's; bareBesideContent holds it to a step with no content left); the model's are its messages,
// reasoning, calls, and the kinds carried with no part, never a function or custom output, which would read back
// as a step of its own.
function recordKindFault(
  step: Step,
  record: StepExtension | CompactionExtension,
): string | undefined {
  const compaction = step.compaction !== undefined && step.source === "system";
  if (compaction !== "compacted" in record) return RECORD_KIND;
  if ("compacted" in record) return undefined;
  if (step.source !== "agent" && record.usage !== undefined) return USAGE_ON_TURN;

  const rules = record.items.map((kept) => kindOf(kept.item.type));
  if (step.source === "agent") {
    if (!rules.every((rule) => responseItem(rule))) return ITEM_KINDS;

    return record.items.some(
      (kept, k) => searchOutputReading(kept.item, record.items.slice(0, k)) === "unmatched",
    )
      ? SEARCH_OUTPUT_UNPAIRED
      : undefined;
  }
  const [only] = rules;
  if (rules.length !== 1 || (only?.side !== "message" && only?.side !== "control")) {
    return ITEM_KINDS;
  }
  if (only.side === "message") return undefined;

  return step.source === "system" ? undefined : BARE_ITEM_PLACE;
}

// Whether a kind rides on a response's record (ITEM_KINDS): the model's message, a response item, or a search
// output; never a function or custom output, which the action's record carries.
function responseItem(rule: ReturnType<typeof kindOf>): boolean {
  if (rule === undefined) return false;

  return rule.side !== "control" && (rule.side !== "output" || rule.pairs === "search");
}

// A kept harness control (ITEM_KINDS) beside content that survives would be written beside a developer message
// and read back as a step of its own, so the record goes, judged on the content the drops leave.
export function bareBesideContent(step: Step, survivors: readonly ContentPart[]): boolean {
  const items = keptItemsOf(step);

  return (
    items.length === 1 && kindOf(items[0]?.item.type)?.side === "control" && survivors.length > 0
  );
}

// A step with its own record as the rules read it: the record when the reader wrote it and it fits the step,
// else none, refused here (a step that goes whole names nothing beneath it, its own refusals dropped with it).
function heldStepRecord(out: Out, given: Step, at: readonly FieldKey[]): Step {
  const judged = heldRecord(out, given, at, {
    ...NAMESPACE_RECORD,
    held: (record) => {
      const shape = recordFault("step", record);
      if (shape !== undefined) return { kind: "fault", fault: `${RECORD_FAULT} (${shape})` };

      const held = record as StepExtension | CompactionExtension;
      const fault =
        recordKindFault(given, held) ?? (unstampedLine(held) ? RECORD_LINE_UNSTAMPED : undefined);

      return fault === undefined ? { kind: "record", record: held } : { kind: "fault", fault };
    },
  });

  return judged.kind === "refused" ? judged.holder : given;
}

// Whether a step's record keeps a line Codex could not have stamped (stampedByCodex): its compacted line, or its
// items' lines and its usage line. The writer lays a kept line at its own timestamp, and the thread's start can be
// one, so a record with such a line is no reading of Codex's file and goes whole, its dependents with it.
function unstampedLine(record: StepExtension | CompactionExtension): boolean {
  const lines =
    "compacted" in record
      ? [record.compacted.line]
      : [
          ...record.items.map((kept) => kept.line),
          ...(record.usage === undefined ? [] : [record.usage.line]),
        ];

  return lines.some((line) => !stampedByCodex(line.timestamp));
}

// A step as the rules read it: its own record held first (heldStepRecord), then its parts' and actions' records
// when the reader wrote them, else none, refused where the holder is checked and stands.
export function heldStep(out: Out, given: Step, at: readonly FieldKey[]): Held {
  const faults = new Map<object, string>();
  const base = heldStepRecord(out, given, at);
  const items = keptItemsOf(base);
  // The reader writes a content part's record with the item it came from (a fresh part the writer is given marks
  // its block alone), and none on an output part or on an action marker.
  const parts = <T extends ContentPart>(
    list: readonly T[],
    listAt: readonly FieldKey[],
    inOutput: boolean,
  ) =>
    list.map((part, index) =>
      holdRecord(part, [...listAt, index], "part", faults, (record) => {
        if (inOutput || part.type === "action") return NO_PART_RECORD;

        const { item, injected } = record as PartExtension;

        return item === undefined && injected === undefined ? PART_RECORD_ITEM : undefined;
      }),
    );
  // A call's record names the kept call item it renders from; one naming another kind of item, or none, is not
  // the reader's, one naming an item an earlier call's record named would write the item twice, and one whose
  // retained output is not what Codex pairs with the call (outputPairs) would read back as an output no call
  // made; the record requires the index, so any goes whole.
  const named = new Set<number>();
  const actions = base.actions?.map((action, index) =>
    holdRecord(
      action.output === undefined
        ? action
        : { ...action, output: parts(action.output, [...at, "actions", index, "output"], true) },
      [...at, "actions", index],
      "action",
      faults,
      (record) => {
        const { item: index, output } = record as ActionExtension;
        const call = items[index]?.item;
        if (call === undefined || !isCallKind(call.type)) return CALL_INDEX;
        if (named.has(index)) return REPEATED_ITEM;
        if (output !== undefined && !outputPairs(call, output.item)) return OUTPUT_KIND;
        if (output !== undefined && !stampedByCodex(output.line.timestamp)) {
          return RECORD_LINE_UNSTAMPED;
        }

        named.add(index);

        return undefined;
      },
    ),
  );

  return {
    step: {
      ...base,
      ...(base.content === undefined
        ? {}
        : { content: parts(base.content, [...at, "content"], false) }),
      ...(actions === undefined ? {} : { actions }),
    },
    faults,
  };
}

// Whether a retained output item is one Codex pairs with the call (`PairKey`): of the call's pairing, under the
// call's call id; a call Codex pairs nothing with (a web search, a local shell call written with a null call_id)
// pairs with no output, which checkKindArguments names by path.
function outputPairs(call: JsonObject, output: JsonObject): boolean {
  const key = pairKeyOf(call);
  const answer = pairKeyOf(output);
  if (key === undefined) return true;

  return answer !== undefined && answer.kind === key.kind && answer.id === key.id;
}

// An image as the writer carries it (`imageCarriage`), admitted: by its blob, whose bytes the document must hold
// and whose size the reader gives back, under a media type the data URL gives back as given, with no URL beside
// the digest; by a data URL, whose own media type the reader gives back with the size of its bytes when it is
// base64 and no size otherwise, so a type that differs refuses the part (ATIF requires the type) and a size that
// differs is refused by path; by any other URL alone, read back as image/*, so a typed one refuses the part and a
// size has no place. A source JSON would spell otherwise refuses the part, which cannot stand without it. The
// carriage, or why the part goes whole.
function admittedCarriage(part: MediaPart, blobs: Blobs): AdmittedCarriage | string {
  const { media_type, digest, uri } = part.source;
  if (![media_type, digest, uri].every(isSpelled)) return `the source ${UNSPELLED}`;

  const carriage = imageCarriage(part.source);
  if (carriage.by !== "blob") {
    if (media_type === carriage.media) return carriage;

    return carriage.by === "data" ? DATA_IMAGE_TYPE : TYPED_URI_IMAGE;
  }
  // The blob goes into a data URL under the type as given, read back by the one decoder.
  if (!mediaTypeCarried(media_type)) return MEDIA_TYPE_FORM;

  const bytes = blobs.get(carriage.digest);

  return bytes === undefined ? NO_BLOB : { ...carriage, bytes };
}

// The bytes an admitted image reads back with: its blob's, a base64 data URL's own, none by another URL.
function carriedBytes(carriage: AdmittedCarriage): Uint8Array | undefined {
  return carriage.by === "url" ? undefined : carriage.bytes;
}

function checkImage(
  out: Out,
  part: MediaPart,
  at: readonly FieldKey[],
  read: Read,
): AdmittedImage | undefined {
  const { size_bytes, uri } = part.source;
  const carriage = admittedCarriage(part, read.blobs);
  if (typeof carriage === "string") {
    refuseField(out, at, carriage);
    return undefined;
  }

  refuseStripped(out, part, read.faults, at);
  knownRecord(out, part, at, {
    kept: KEPT.image,
    noField: NO_FIELD,
    nested: [{ key: "source", kept: KEPT.imageSource }],
  });
  const source = [...at, "source"];
  if (carriage.by === "blob" && uri !== undefined) refuseField(out, [...source, "uri"], BLOB_IMAGE);
  const admitted: AdmittedImage = { ...part, type: "image", carriage };
  if (size_bytes === undefined) return admitted;

  const bytes = carriedBytes(carriage);
  if (bytes === undefined) refuseField(out, [...source, "size_bytes"], URI_IMAGE);
  else if (size_bytes !== bytes.byteLength) {
    refuseField(
      out,
      [...source, "size_bytes"],
      carriage.by === "blob" ? BLOB_IMAGE_SIZE : DATA_IMAGE_SIZE,
    );
  }

  return admitted;
}

// A reasoning item spells its text by its lists, so a part naming none, or a text JSON would spell otherwise,
// goes whole; its signature goes by path when JSON would spell it otherwise.
function checkReasoning(
  out: Out,
  part: ReasoningPart,
  at: readonly FieldKey[],
  read: Read,
): ReasoningPart | undefined {
  const { text, signature, summarized } = part.reasoning;
  if (text === undefined) {
    refuseField(out, at, EMPTY_REASONING);
    return undefined;
  }
  if (!isSpelled(text)) {
    refuseField(out, at, `the text ${UNSPELLED}`);
    return undefined;
  }

  refuseStripped(out, part, read.faults, at);
  knownRecord(out, part, at, {
    kept: KEPT.reasoning,
    noField: NO_FIELD,
    nested: [{ key: "reasoning", kept: KEPT.reasoningContent }],
  });
  if (summarized === false) refuseField(out, [...at, "reasoning", "summarized"], NOT_SUMMARIZED);
  if (!isSpelled(signature))
    refuseField(out, [...at, "reasoning", "signature"], `the signature ${UNSPELLED}`);

  return part;
}

// A text JSON would spell otherwise takes its part; one that stands is held to its record, its keys, and its
// namespaces.
function checkText(
  out: Out,
  part: TextPart,
  at: readonly FieldKey[],
  read: Read,
): TextPart | undefined {
  if (!isSpelled(part.text)) {
    refuseField(out, at, `the text ${UNSPELLED}`);
    return undefined;
  }

  refuseStripped(out, part, read.faults, at);
  knownRecord(out, part, at, { kept: KEPT.text, noField: NO_FIELD });

  return part;
}

// The adapter admits text and images alone in a tool output (the pinned format takes more, each refused by path,
// gaps/codex.md): a part of either kind is held to its own rules, any other goes whole. The part as admitted,
// none when it is refused whole, so a rule on what is left can tell.
function checkOutputPart(
  out: Out,
  part: OutputContentPart,
  read: Read,
  at: readonly FieldKey[],
): AdmittedMessagePart | undefined {
  if (part.type === "text") return checkText(out, part, at, read);
  if (part.type === "image") return checkImage(out, part, at, read);

  refuseField(out, at, NO_OUTPUT_FORM);

  return undefined;
}

// A text or an image is a message part; a reasoning part is an item of a response alone; a marker is its call's,
// one of the calls the rules admitted (`admitted`); a data part, and any other media, has no item. A part goes
// whole by its kind and place, by its image's carriage, or by its reasoning's lists, with nothing under it named;
// one that stands is held to its record, its keys, and its namespaces. The part as admitted, with its carriage
// or its action, none when it is refused whole, so a rule on what is left can tell.
function checkPart(
  out: Out,
  part: ContentPart,
  read: Read,
  at: readonly FieldKey[],
  admitted: readonly AdmittedAction[],
): ItemPart | undefined {
  if (part.type === "text") return checkText(out, part, at, read);
  if (part.type === "image") return checkImage(out, part, at, read);
  if (part.type === "reasoning") {
    if (read.step.source === "agent") return checkReasoning(out, part, at, read);

    refuseField(out, at, RESPONSE_REASONING);

    return undefined;
  }
  if (part.type === "action") {
    const action = admitted.find((own) => own.action_id === part.action_id);
    if (action === undefined) {
      refuseField(out, at, NO_ACTION);
      return undefined;
    }

    refuseStripped(out, part, read.faults, at);
    knownRecord(out, part, at, { kept: KEPT.marker, noField: NO_FIELD });

    return { ...part, action };
  }

  refuseField(out, at, `a ${part.type} part ${NO_ITEM}`);

  return undefined;
}

/** A standing step's assignments (assignmentsOf), with the content index of each part judged. */
interface StepAssignments {
  readonly own: Assignments;
  readonly indexOf: ReadonlyMap<ContentPart, number>;
}

// The calls the retained-call rules alone take whole: gone with them judged, standing without.
function retainedRuleCalls(read: Read): Set<number> {
  return new Set(callFates(read).gone.keys()).difference(
    new Set(callFates(read, false).gone.keys()),
  );
}

// The assignments of a standing step: judged on the parts the drops leave (survivors less byText, the mismarked as
// their marks' drop leaves them) and the calls that stand, each judged part under its content index. A call the
// retained-call rules alone took stands with its marker while it is in `unsettled` (the shift reads it before
// those rules, since a shifted call renders as a fresh function_call that carries its arguments whole), and is
// gone otherwise.
function stepAssignments(
  entry: StepWalk,
  stepAt: readonly FieldKey[],
  unsettled: ReadonlySet<number>,
): StepAssignments {
  const { step, survivors, byText, mismarked, rules } = entry;
  const content = step.content ?? [];
  const actions = step.actions ?? [];
  const gone = new Set(rules.map((field) => field.path));
  const byRules = (j: number) =>
    gone.has(fieldPath(...stepAt, "actions")) || gone.has(fieldPath(...stepAt, "actions", j));
  const standing = actions.flatMap((_action, j) => (unsettled.has(j) || !byRules(j) ? [j] : []));
  const survivorAt = new Map(survivors.map((survivor) => [survivor.index, survivor.part]));
  // Judged by position, never by identity (an edit may place one part object twice): each part taken at the
  // position it stands at, a copy per position so the plan tells them apart.
  const judged = content.flatMap((part, index): [ItemPart<Action, MessagePart>, number][] => {
    const survivor = survivorAt.get(index);
    if (survivor === undefined) {
      if (part.type !== "action") return [];

      const call = actions.findIndex((action) => action.action_id === part.action_id);
      const action = actions[call];

      return action !== undefined && unsettled.has(call) ? [[{ ...part, action }, index]] : [];
    }
    if (byText.includes(index)) return [];

    return [
      [mismarked.includes(index) ? withoutRecordKey(survivor, "injected") : { ...survivor }, index],
    ];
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
// again. The shift is a fixed point over the retained-call rules: the calls they alone took are settled in
// order, each read with the earlier ones gone and itself and the later ones standing (an earlier one gone may
// shift it; a later one cannot), so it shifts and renders anew or is gone; with every one settled, the calls past
// their items shift. The marking runs until no reading shifts a call, so the admission finds none. Whether any
// record went.
export function dropShiftedRecords(entry: StepWalk, stepAt: readonly FieldKey[]): boolean {
  const retained =
    entry.step.source === "agent"
      ? [...retainedRuleCalls(entry.read)].toSorted((a, b) => a - b)
      : [];
  const shifted = retained
    .map((_call, k) => k)
    .concat(retained.length)
    .map((k) => stepAssignments(entry, stepAt, new Set(retained.slice(k))).own.shifted)
    .find((own) => own.length > 0);
  if (shifted === undefined) return false;

  // The refusals come in the order the readings found the shifts, which a later action can lead.
  const actions = [...(entry.step.actions ?? [])];
  for (const j of shifted) {
    const action = actions[j];
    if (action !== undefined) {
      actions[j] = withoutRecord(entry.held, action, [...stepAt, "actions", j], ITEM_SHIFT);
    }
  }
  entry.read = { ...entry.read, step: { ...entry.step, actions } };
  entry.step = entry.read.step;
  entry.rules = [];
  Object.assign(entry, checkStep(entry.rules, entry.read, stepAt));

  return true;
}

// The paths the assignments name on a standing step once the marking settled them (no call's record shifts any
// more): each misplaced index, and each kept item no slot expresses by its path, the record whole when none is.
export function admitAssignments(
  entry: StepWalk,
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
function erroredByOutput(parts: readonly AdmittedMessagePart[]): boolean {
  const [only] = parts;

  return parts.length === 1 && only?.type === "text" && exitedNonZero(only.text);
}

/** The kept call item an action's record names, read for the rules: the retained record as the builder takes it, or why the call goes whole instead (a custom item whose call carries no one input string). */
type RetainedReading = Retained | { readonly refused: string };

// The kept call item an action renders from, when its record names one, by the item's kind; a custom item's
// call carries one input string JSON spells as given, else the call goes whole (NO_CUSTOM_INPUT), since the item
// has nothing of it to carry and the writer would put an empty input in its place. A record naming no call item
// was stripped (heldStep, CALL_INDEX), so such an action renders afresh.
function retainedOf(action: Action, step: Step): RetainedReading | undefined {
  const index = extensionOf<ActionExtension>(action)?.item;
  if (index === undefined) return undefined;

  const kept = keptItemsOf(step)[index];
  if (kept === undefined) return undefined;

  const { type } = kept.item;
  if (type === "web_search_call") return { kind: type, index, kept };
  if (type === "function_call" || type === "local_shell_call") return { kind: type, index, kept };
  if (type !== "custom_tool_call") return undefined;

  const input = action.arguments?.input;

  return typeof input === "string" && isSpelled(input)
    ? { kind: type, index, kept, input }
    : { refused: NO_CUSTOM_INPUT };
}

// Whether a retained call's written item id (one the reader named the action by the item's own id) is another
// holder's (IdCensus): an edited id that any retained holder or a second edited action carries, or an unedited one
// another retained holder carries first in document order.
function writtenIdTaken(action: Action, kept: KeptItem, holder: string, ids: IdCensus): boolean {
  if (!idWrittenFromAction(kept.item)) return false;

  const id = action.action_id;
  if (id !== kept.item.id) {
    return (ids.retained.get(id) ?? 0) > 0 || (ids.edited.get(id) ?? 0) > 1;
  }

  return (ids.retained.get(id) ?? 0) > 1 && ids.first.get(id) !== holder;
}

// The holder key of a step's kept item in the census (IdCensus `first`): the step's position and the item's.
export function holderKey(position: number, index: number): string {
  return `${position}:${index}`;
}

// Why a retained call of a kind that names no tool goes whole: another name than the kind's (no field holds it),
// an item id another holder of the document carries (the id is written from the action; the holder is keyed by
// the step's position, `read.position`), or a local shell call whose arguments are no exec action Codex reads
// (the item cannot stand without one).
function kindCallGone(
  action: Action,
  retained: Retained | undefined,
  read: Read,
): string | undefined {
  if (retained?.kind !== "local_shell_call" && retained?.kind !== "web_search_call") {
    return undefined;
  }
  if (action.name !== actionRuleOf(retained.kind)?.actionName) return FIXED_CALL_NAME;
  if (writtenIdTaken(action, retained.kept, holderKey(read.position, retained.index), read.ids)) {
    return DUPLICATE_ITEM_ID;
  }
  if (retained.kind !== "local_shell_call") return undefined;

  const fault = actionFault(retained.kind, action.arguments);

  return fault === undefined ? undefined : `${NO_EXEC_ACTION} (${fault})`;
}

// Why a retained call's output has no line of its own kind: a web search pairs with nothing, and a local shell
// call Codex wrote with a null call_id pairs with none (NO_CALL_ID_OUTPUT); nothing for a call that writes one.
function outputUnwritable(retained: Retained | undefined): string | undefined {
  if (retained === undefined || pairKeyOf(retained.kept.item) !== undefined) return undefined;

  return kindOf(retained.kind)?.pairs === undefined ? WEB_SEARCH_OUTPUT : NO_CALL_ID_OUTPUT;
}

// The argument keys a retained call of a kind carries, which alone the reader reads back: a custom call its input,
// a local shell call and a web search the keys their action declares (actionKeysOf).
function declaredArgumentKeys(
  action: Action,
  retained: Retained | undefined,
): readonly string[] | undefined {
  if (retained?.kind === "custom_tool_call") return ["input"];
  if (retained?.kind !== "local_shell_call" && retained?.kind !== "web_search_call") {
    return undefined;
  }

  return actionKeysOf(retained.kind, action.arguments ?? {});
}

// The arguments a kept call kind can carry: the keys it declares, each other key going by its path; a web
// search's as the action Codex reads, or none; and an output where the kind writes one (outputUnwritable).
function checkKindArguments(
  out: Out,
  action: Action,
  retained: Retained | undefined,
  at: readonly FieldKey[],
): boolean {
  const declared = declaredArgumentKeys(action, retained);
  if (declared === undefined) return false;

  const reason = retained?.kind === "custom_tool_call" ? CUSTOM_INPUT : ACTION_KEYS_ONLY;
  for (const key of Object.keys(action.arguments ?? {})) {
    if (!declared.includes(key)) refuseField(out, [...at, "arguments", key], reason);
  }
  const fault =
    retained?.kind === "web_search_call" && action.arguments !== undefined
      ? actionFault(retained.kind, action.arguments)
      : undefined;
  if (fault !== undefined)
    refuseField(out, [...at, "arguments"], `${WEB_SEARCH_ACTION} (${fault})`);
  const unwritable = outputUnwritable(retained);
  if (unwritable !== undefined && action.output !== undefined) {
    refuseField(out, [...at, "output"], unwritable);
  }

  return fault !== undefined;
}

// The action as the builder takes it: the kept call item it renders from, and its output as the parts that
// stand (none where no output line is written).
function admittedAction(
  action: Action,
  retained: Retained | undefined,
  output: readonly AdmittedMessagePart[] | undefined,
): AdmittedAction {
  const { output: _given, ...rest } = action;
  const answered = output === undefined ? rest : { ...rest, output };
  if (retained === undefined) return answered;
  if (retained.kind === "web_search_call") return { ...rest, retained };
  if (retained.kind === "custom_tool_call") return { ...answered, retained };

  return { ...answered, retained };
}

// The output that answers the call (an output line is written), as the drops leave it and the reader will read
// it: none where the kind cannot write one (checkKindArguments), so its parts are not judged, and none where no
// part of it survives; an output given as an empty list is an answer, an output item with no parts, read back as
// the empty list.
function answeredOutput(
  out: Out,
  action: Action,
  retained: Retained | undefined,
  read: Read,
  at: readonly FieldKey[],
): AdmittedMessagePart[] | undefined {
  if (outputUnwritable(retained) !== undefined || action.output === undefined) return undefined;

  const left: AdmittedMessagePart[] = [];
  for (const [index, part] of action.output.entries()) {
    const admitted = checkOutputPart(out, part, read, [...at, "output", index]);
    if (admitted !== undefined) left.push(admitted);
  }

  return action.output.length === 0 || left.length > 0 ? left : undefined;
}

// The output and the errored flag are judged on the output parts the drops leave, the output the reader will
// read: an output none of whose parts survive is none (the empty list left goes whole with them), so an end has
// no line to carry it and a retained output item no line to ride on; a false flag reads back as none, a true one
// the output does not say has no mark; an empty arguments object is the call item's text for none.
function checkAction(
  out: Out,
  action: Action,
  retained: Retained | undefined,
  read: Read,
  at: readonly FieldKey[],
): AdmittedAction {
  knownRecord(out, action, at, { kept: KEPT.action, noField: NO_FIELD });
  refuseStripped(out, action, read.faults, at);
  // The arguments go once: an empty object the kind check named as no action of the kind's is not named again.
  const argumentsGone = checkKindArguments(out, action, retained, at);
  if (
    !argumentsGone &&
    action.arguments !== undefined &&
    Object.keys(action.arguments).length === 0
  ) {
    refuseField(out, [...at, "arguments"], EMPTY_ARGUMENTS);
  }
  const output = answeredOutput(out, action, retained, read, at);
  if (output === undefined && action.end_time !== undefined) {
    refuseField(out, [...at, "end_time"], END_WITHOUT_OUTPUT);
  }
  if (output === undefined && extensionOf<ActionExtension>(action)?.output !== undefined) {
    const record = [...at, "extensions", VERBATIM_EXTENSION_NAMESPACE, "output"];
    refuseField(out, record, OUTPUT_RECORD_UNWRITTEN);
  }
  const failed = erroredByOutput(output ?? []);
  if (action.errored === true && !failed) refuseField(out, [...at, "errored"], NO_FAILURE_MARK);
  if (action.errored === false) {
    refuseField(out, [...at, "errored"], failed ? FAILED_BY_OUTPUT : FALSE_FLAG);
  }

  return admittedAction(action, retained, output);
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
export function lineEnds(reduced: AdmittedStep): LineEnds {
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
  for (const key of ["content", "actions", "metrics", "stop_reason"] as const) {
    if (step[key] !== undefined) refuseField(out, [...at, key], COMPACTED_ONLY);
  }
  if (step.model !== undefined) refuseField(out, [...at, "model"], RESPONSE_ONLY);
  knownRecord(out, step.compaction ?? {}, [...at, "compaction"], {
    kept: KEPT.compaction,
    noField: COMPACTED_ONLY,
  });
  const payload = extensionOf<CompactionExtension>(step)?.compacted.payload;
  const entries = payload?.replacement_history_metadata ?? [];
  for (let j = payload?.replacement_history.length ?? 0; j < entries.length; j += 1) {
    const entry = ["extensions", VERBATIM_EXTENSION_NAMESPACE, "compacted", "payload"];
    refuseField(out, [...at, ...entry, "replacement_history_metadata", j], SURPLUS_METADATA);
  }
}

// A person's or the harness's step: a response alone writes a usage record, so only a response holds metrics
// and a model, only a response holds call items, whose markers go with the actions, and only a response's last
// item carries the status a stop reason is spelled with.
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
  if (step.stop_reason !== undefined) refuseField(out, [...at, "stop_reason"], STOP_ON_RESPONSE);
}

/**
 * A response's stop reason against the last item the step writes, judged on the step the other drops leave (the
 * plan's last slot moves with them): refused where that item carries no status (a reasoning item), where no item
 * status spells the word, and where the spelling would read back as another word (harness/end-state.ts).
 */
export function checkStopReason(out: Out, step: AdmittedStep, at: readonly FieldKey[]): void {
  if (step.source !== "agent" || step.stop_reason === undefined) return;

  const last = planItems(step).items.at(-1);
  if (last?.kind !== "message" && last?.kind !== "call") {
    refuseField(out, [...at, "stop_reason"], NO_LAST_STATUS);
    return;
  }

  const spelled = spellingOf(step.stop_reason, last.kind === "call");
  switch (spelled.kind) {
    case "item":
      return;
    case "refused":
      refuseField(out, [...at, "stop_reason"], spelled.refused);
      return;
    case "readsBack":
      refuseReadBack(out, [...at, "stop_reason"], spelled.readsBackAs, spelled.sentence);
      return;
    default:
      spelled satisfies never;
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
    knownRecord(out, step.model, [...at, "model"], {
      kept: KEPT.stepModel,
      noField: MODEL_NAME_ONLY,
    });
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

  knownRecord(out, step.metrics, [...at, "metrics"], { kept: KEPT.metrics, noField: NO_FIELD });
  for (const count of CACHE_COUNTS) {
    if (step.metrics[count] === 0) refuseField(out, [...at, "metrics", count], ZERO_COUNT);
  }
}

/** How a response's calls fare under the rules: the calls that go whole by index, with why, and for each that stands the kept call item it renders from, none for a fresh one. */
interface CallFates {
  readonly gone: ReadonlyMap<number, string>;
  readonly retained: ReadonlyMap<number, Retained | undefined>;
}

/** One call's verdict: gone for the reason, or standing with the kept call item it renders from. */
type Verdict =
  | { readonly gone: string; readonly retained?: undefined }
  | { readonly gone?: undefined; readonly retained: Retained | undefined };

// A call goes whole, with its markers, when a retained-call rule takes it (a retained custom call with no string
// input: retainedOf; a retained local shell or web search call under another name, a taken id or no exec action:
// kindCallGone; `retainedRules` turns these off for the shift's reading, under which such a call stands and
// renders afresh, as a shifted call does), when its id or name JSON would spell otherwise (the call item cannot
// stand without them), or when it sits out of the order the reader gives the calls back in: the markers' calls in
// content order, then the calls no part names, which the plan lays after the content (markedContent); a marker
// naming no call, or a second for one, is checkParts's own.
function callFates(read: Read, retainedRules = true): CallFates {
  const { step } = read;
  const actions = step.actions ?? [];
  const gone = new Map<number, string>();
  const retained = new Map<number, Retained | undefined>();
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
  const unmarked = actions.flatMap((_action, call) => (seen.has(call) ? [] : [call]));
  const judge = (action: Action): Verdict => {
    if (![action.action_id, action.name].every(isSpelled)) {
      return { gone: `the id or name ${UNSPELLED}` };
    }

    const reading = retainedOf(action, step);
    if (reading !== undefined && "refused" in reading) {
      return retainedRules ? { gone: reading.refused } : { retained: undefined };
    }

    const byKind = retainedRules ? kindCallGone(action, reading, read) : undefined;

    return byKind === undefined ? { retained: reading } : { gone: byKind };
  };
  let last = -1;
  for (const call of [...named, ...unmarked]) {
    const verdict = judge(actions[call] as Action);
    if (verdict.gone !== undefined) gone.set(call, verdict.gone);
    else if (call < last) gone.set(call, MARKER_ORDER);
    else {
      last = call;
      retained.set(call, verdict.retained);
    }
  }

  return { gone, retained };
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
  gone: ReadonlyMap<number, string>,
  seen: PartsSeen,
): string | undefined {
  if (part.type === "action") {
    const call = seen.actions.findIndex((action) => action.action_id === part.action_id);
    const fate = gone.get(call);
    if (fate !== undefined) return markerReason(fate);

    return seen.named.has(part.action_id) ? REPEATED_MARKER : undefined;
  }
  const kept = keptReasoningOf(step, part);

  return kept !== undefined && seen.reasoned.has(kept) ? REPEATED_ITEM : undefined;
}

// A step's parts: a person's markers go with the step's calls (checkTurnStep names them), and each other part goes
// by partGone or is held to its own rules, a marker with the admitted call it names. Returns the parts that
// survive, each at its content index.
function checkParts(
  out: Out,
  read: Read,
  at: readonly FieldKey[],
  gone: ReadonlyMap<number, string>,
  callsGo: boolean,
  admitted: readonly AdmittedAction[],
): Survivor[] {
  const { step } = read;
  const seen: PartsSeen = { actions: step.actions ?? [], named: new Set(), reasoned: new Set() };
  const survivors: Survivor[] = [];
  for (const [index, part] of (step.content ?? []).entries()) {
    const partAt = [...at, "content", index];
    if (part.type === "action" && callsGo) continue;

    const whole = partGone(step, part, gone, seen);
    if (whole !== undefined) {
      refuseField(out, partAt, whole);
      continue;
    }
    const survivor = checkPart(out, part, read, partAt, admitted);
    if (survivor === undefined) continue;

    if (part.type === "action") seen.named.add(part.action_id);
    const kept = keptReasoningOf(step, part);
    if (kept !== undefined) seen.reasoned.add(kept);
    survivors.push({ part: survivor, index });
  }

  return survivors;
}

/** What a step's own rules leave of it: the parts that survive, and the calls the rules admitted, each with the output that answers it. */
interface Checked {
  readonly survivors: readonly Survivor[];
  readonly admitted: readonly AdmittedAction[];
}

// A step's parts and actions: a person's calls go whole (checkTurnStep names them), a response's call that goes
// whole is named once, with its markers, and a list none of whose elements would survive goes whole, since the
// empty list left behind reads back as none. The calls are judged first, so a marker carries the call the rules
// admitted; the calls' refusals follow the parts' in the pass, as the document orders them. The times the step's
// lines carry are judged once every drop is settled (checkTimes).
function checkCalls(out: Out, read: Read, at: readonly FieldKey[]): Checked {
  const { step } = read;
  const callsGo = step.source !== "agent" && step.actions !== undefined;
  const fates = callsGo ? { gone: new Map(), retained: new Map() } : callFates(read);
  const calls: Out = [];
  const admitted = callsGo ? [] : checkActions(calls, read, at, fates);
  const own: Out = [];
  const survivors = checkParts(own, read, at, fates.gone, callsGo, admitted);
  if ((step.content ?? []).length > 0 && survivors.length === 0) {
    refuseField(out, [...at, "content"], NOTHING_LEFT);
  } else {
    out.push(...own);
  }
  out.push(...calls);

  return { survivors, admitted };
}

// A response's actions: a list none of whose calls would survive goes whole, else each call that goes whole is
// named once and each that stays is held to its own rules. Returns the calls admitted.
function checkActions(
  out: Out,
  read: Read,
  at: readonly FieldKey[],
  fates: CallFates,
): AdmittedAction[] {
  const actions = read.step.actions ?? [];
  if (actions.length > 0 && fates.gone.size === actions.length) {
    // The list goes as one holder, each call's own reason kept beside it.
    const reasons = [...fates.gone].map(([j, why]) => `actions[${j}]: ${why}`).join("; ");
    refuseField(out, [...at, "actions"], `${NOTHING_LEFT} (${reasons})`);
    return [];
  }

  const admitted: AdmittedAction[] = [];
  for (const [index, action] of actions.entries()) {
    const gone = fates.gone.get(index);
    if (gone !== undefined) {
      refuseField(out, [...at, "actions", index], gone);
      continue;
    }

    const path = [...at, "actions", index];
    admitted.push(checkAction(out, action, fates.retained.get(index), read, path));
  }

  return admitted;
}

// A checkpoint is the harness's step; a compaction on a person's or the model's step is refused by itself, and
// the step is held to its own kind's rules besides, since that is what it is once the compaction is dropped. An
// empty content or actions list reads back as none, so an explicit one goes by its path.
// Returns what survives the drops, for the rules judged on what is left.
export function checkStep(out: Out, read: Read, at: readonly FieldKey[]): Checked {
  const { step } = read;
  knownRecord(out, step, at, { kept: KEPT.step, noField: NO_FIELD });
  if (step.compaction !== undefined && step.source === "system") {
    checkCheckpoint(out, step, at);
    return { survivors: [], admitted: [] };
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

// Whether the step carries the output of a tool search the harness ran, paired with its call
// (searchOutputReading), which the reader reads as the end of the response, as it reads a call's output.
function closedBySearchOutput(step: Step): boolean {
  const items = keptItemsOf(step);

  return items.some((kept, k) => searchOutputReading(kept.item, items.slice(0, k)) === "paired");
}

// Codex tells two responses apart by the usage record or the output between them: a response that would write
// neither (no metrics that survive, no call whose output survives, no carried search output), followed on the
// document the drops leave by another response, would read back as part of it, so it goes whole.
export function apart(entry: StepWalk, next: StepWalk | undefined): boolean {
  const { step } = entry;
  if (step.source !== "agent" || next?.step.source !== "agent") return false;

  const counted = step.metrics !== undefined && metricsCarried(step.metrics);

  const answered = entry.admitted.some((call) => call.output !== undefined);

  return !counted && !answered && !closedBySearchOutput(step);
}

// The source a step reads back with, as the reader derives it from the role the step is written with and its
// text: the model's by role; the developer's is the harness's; a user item is the harness's while its line
// retains no source and every part is a block by its opening or the base text, else the person's. A step that
// would read back as the other side's goes whole, since the rollout marks no author beside the role.
export function readBackSource(
  step: Step,
  survivors: readonly ItemPart<Action, MessagePart>[],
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
  left: readonly (readonly [ItemPart<Action, MessagePart>, number])[],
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

// A part the rules cannot type, or a call they cannot: the walk refused it by path on this very pass
// (checkPart, checkAction, retainedOf), and the document the drops leave holds none, so none is met here.
function unreachable(what: string, why: string): never {
  throw new Error(`the codex walk refused ${what} on this pass, so it cannot stand here: ${why}`);
}

/**
 * A part of a step the drops left, as the rules typed it (checkPart): a text or a reasoning part as it is, an
 * image with its carriage, a marker with the action it names among `actions`. The walk's own reading of a part
 * it judged.
 */
function admittedPart<A extends Action>(
  part: ContentPart,
  actions: readonly A[],
  blobs: Blobs,
): ItemPart<A> {
  if (part.type === "text" || part.type === "reasoning") return part;
  if (part.type === "image") {
    const carriage = admittedCarriage(part, blobs);

    return typeof carriage === "string"
      ? unreachable("an image", carriage)
      : { ...part, type: "image", carriage };
  }
  if (part.type === "action") {
    const action = actions.find((own) => own.action_id === part.action_id);

    return action === undefined ? unreachable("a marker", NO_ACTION) : { ...part, action };
  }

  return unreachable(`a ${part.type} part`, NO_ITEM);
}

// An output part of a call the drops left, as the rules typed it (checkOutputPart).
function admittedOutputPart(part: OutputContentPart, blobs: Blobs): AdmittedMessagePart {
  if (part.type === "text") return part;
  if (part.type !== "image") return unreachable("an output part", NO_OUTPUT_FORM);

  const carriage = admittedCarriage(part, blobs);

  return typeof carriage === "string"
    ? unreachable("an output image", carriage)
    : { ...part, type: "image", carriage };
}

// A call of a step the drops left, as the rules typed it (checkAction).
function admittedCallOf(action: Action, step: Step, blobs: Blobs): AdmittedAction {
  const reading = retainedOf(action, step);
  if (reading !== undefined && "refused" in reading) unreachable("a call", reading.refused);

  const retained = reading;
  const unwritable = outputUnwritable(retained);
  if (unwritable !== undefined && action.output !== undefined) unreachable("an output", unwritable);

  return admittedAction(
    action,
    retained,
    action.output?.map((part) => admittedOutputPart(part, blobs)),
  );
}

/**
 * A step the drops so far leave, as the rules admitted it: the stripped step with its parts and calls typed as
 * checkPart and checkAction type them, so the plan reads it as the writer will. The walk's own reading of the
 * stripped document (walk.ts: checkTimes, checkStopReasons, plannedBody, refuseDerived), where what the rules
 * refused is already gone. The step must be one of the reduced document, every field the pass refused stripped
 * from it: a part or call the rules refuse has no typed form, and meeting one here throws (unreachable), the
 * walk's own invariant rather than a reader's guard.
 */
export function admittedStep(step: Step, blobs: Blobs): AdmittedStep {
  const { content: given, actions: calls, ...rest } = step;
  const actions = calls?.map((action) => admittedCallOf(action, step, blobs));
  const content = given?.map((part) => admittedPart(part, actions ?? [], blobs));

  return {
    ...rest,
    ...(content === undefined ? {} : { content }),
    ...(actions === undefined ? {} : { actions }),
  };
}
