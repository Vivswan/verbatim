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

import type { Blobs } from "../../../atif/document/blobs.ts";
import { modelOf, rootTrajectory, UnwritableDocumentError } from "../../../atif/document/model.ts";
import type {
  Action,
  AgentMetadata,
  AtifTrajectory,
  ContentPart,
  ExtensionRecord,
  MediaPart,
  Step,
  StepMetrics,
  StepSource,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../atif/document/records.ts";
import {
  allRefused,
  DERIVED_HEADER,
  type FieldKey,
  fieldKeys,
  fieldPath,
  foldEmptied,
  OWN_HEADER,
  refuseDerived,
  refuseDocumentRecords,
  refuseEncoding,
  refuseField,
  refuseKeys,
  refuseNamespaces,
  refuseUnwrittenNamespace,
  type SessionWalk,
  trajectoryKeys,
  type UnsupportedField,
  withoutFields,
} from "../../contract/records.ts";
import type {
  ActionExtension,
  CompactionExtension,
  LineEnvelope,
  PartExtension,
  StepExtension,
  TrajectoryExtension,
} from "../harness/records.ts";
import { HARNESS_NAME } from "../harness/records.ts";
import { keptSummaryOf } from "../store/items.ts";
import {
  attachedUsageLines,
  inputTexts,
  isCallKind,
  messageRole,
  type Plan,
  planItems,
  planLines,
  slotTime,
  writesTurnContext,
} from "../store/plan.ts";
import {
  type Assignments,
  assignmentsOf,
  type Holder,
  ITEM_INDEX,
  ITEM_SHIFT,
  keptItemsOf,
  UNEXPRESSED_ITEM,
  unrecorded,
  withoutRecordKey,
} from "./assignments.ts";
import { type RecordKind, recordFault } from "./retained.ts";
import {
  blockKind,
  exitedNonZero,
  extensionOf,
  type ImageCarriage,
  imageCarriage,
  isKeptRecord,
  isSpelled,
  isUnlistableName,
  mediaTypeCarried,
  rolloutStamp,
} from "./util.ts";

// The reason each rule gives, in the words the refusal carries.
const NO_FIELD = "no rollout line has a field for it";
const RESPONSE_ONLY =
  "the usage record is the only line that holds it, and only a response writes one";
const CALL_ONLY = "only a response holds a call item";
const COMPACTED_ONLY = "a compacted line holds the summary and the replacement history alone";
const NOT_HARNESS = "a compacted line is the harness's own step, never a person's or the model's";
const MODEL_NAME_ONLY = "a usage record names a model, nothing more about it";
const AGENT_MODEL_ONLY =
  "the turn contexts name the model and session_meta its provider, nothing more";
const ONE_THREAD = "a rollout is one thread; the root trajectory is it";
const NO_ITEM = "has no Codex item";
const NO_OUTPUT_FORM = "a tool output holds text and images alone";
const NO_ACTION = "names no action of its step";
const NO_FAILURE_MARK =
  "the rollout marks no failed call; the reader derives the flag from a one-text output's non-zero exit line";
const FAILED_BY_OUTPUT = "the output's exit line says the call failed";
const FALSE_FLAG =
  "the rollout marks no unfailed call either; the reader gives the flag only where the output's exit line says the call failed, so a false one reads back as none";
const ZERO_COUNT = "the usage object's zero is ATIF's absence; name no count or a positive one";
const NOT_SUMMARIZED =
  "a reasoning item spells a summary by its summary list alone; false is its absence";
const EMPTY_REASONING =
  "a reasoning item spells its text by its summary and content lists, and this part names none; an empty text would stand in";
const URI_IMAGE = "an input_image by URL carries the URL alone, with no size";
const TYPED_URI_IMAGE =
  "an input_image by URL carries the URL alone and reads back as image/*; a typed one has no place";
const BLOB_IMAGE = "an image by digest carries its bytes; a URL beside the digest has no field";
const BLOB_IMAGE_SIZE = "an image by digest reads back with its blob's own size";
const NO_BLOB =
  "an image by digest carries its blob, and the document holds no bytes under this one";
const MEDIA_TYPE_FORM =
  "an image by digest is written as a data URL under its media type, which reads back as type/subtype alone; this one would not come back as given";
const REPEATED_MARKER = "a second marker naming one call; the item would carry the call twice";
const REPEATED_ITEM =
  "a second holder naming one kept item; the file would carry the item twice under its id";
const DATA_IMAGE_TYPE =
  "an input_image by data URL reads back with the URL's own media type; another type has no place";
const DATA_IMAGE_SIZE = "an input_image by data URL reads back with its bytes' own size";
const CUSTOM_INPUT = "a custom tool call carries its input text alone";
const NO_CUSTOM_INPUT =
  "a custom tool call's input is one string, and this call has none; the item would carry an empty one in its place";
const CALL_GONE = "names a call that goes whole";
const RESPONSE_REASONING =
  "a reasoning item belongs to a response; on another step it would read back as one";
const ALL_REFUSED = "none of its keys has a field, so the record goes whole";
const ZERO_ONLY =
  "every count it has is a zero the usage object spells as absence, so the record goes whole";
const TELLS_APART =
  "the store tells two responses apart by the usage record or the output between them, and this one has neither before the response after it; keep its metrics or merge the steps";
const MIRROR =
  "the base developer step is the source of the base instructions, and this mirror differs from it";
const NO_TURN_LINE =
  "the turn contexts carry the trajectory's model, and this document writes none: no step opens a turn, and no kept turn context keeps an item";
const BASE_INSTRUCTIONS = "base_instructions";
const UNNAMEABLE_START =
  "the rollout file is named by the start's UTC day and clock with a four-digit year, which this text names none of";
const UNRESUMABLE_START =
  "Codex reads a thread's start back in milliseconds and takes a count before 2020 as seconds (epoch_millis_to_datetime in its state crate), so a start before 1969-09-26T12:49:58.772Z falls outside its calendar on resume and the thread fails to read";

// The earliest start Codex resumes, in milliseconds since the epoch: the smallest count whose thousandfold its
// calendar still holds (measured: 1969-09-26T12:49:58.772Z resumes, one millisecond earlier fails).
const EARLIEST_RESUMED_START_MS = -8334601228;
const UNLISTABLE_NAME =
  "Codex parses a rollout file's stamp as a calendar time and lists no file named otherwise; this retained name has a 60th second, an impossible day, or an hour past 23";
const COUNTS_MISSING =
  "the usage record writes an input and an output count; this record lacks one, or spells one as a negative zero, and a zero would stand in";
const EMPTY_LIST = "an empty list reads back as none; the rollout cannot tell them apart";
const NOTHING_LEFT = "nothing of it would come back, and the empty list left reads back as none";
const EMPTY_ARGUMENTS =
  "an empty arguments object reads back as none; the call item's text cannot tell them apart";
const NO_SUMMARY =
  "a compacted line holds its summary message, and this compaction names none; an empty one would stand in";
const UNMARKED_ACTION =
  "no marker in the content names it; the reader gives every call a marker, so the content would not come back as given";
const MARKER_ORDER =
  "the reader places the calls in their markers' order; this call and its marker sit out of the calls' order";
const SOURCE_BY_TEXT =
  "the rollout tells the harness's message from a person's by the role and the text's opening alone, and this step would read back as the other's";
const END_WITHOUT_OUTPUT = "an output line carries a call's end, and this call has no output";
const START_ON_LINE =
  "a step's start is its first line's time, and this step's first line carries its call's start";
const END_ON_LINE =
  "a step's end is its last line's time, and this step's last line carries another time: its one line the start, an output its call's end, a call its start";
const MISMARKED =
  "the reader marks a part by its text alone, on the harness's or the person's message on a line retaining no source: the base part by the base text the file carries, a block by its opening; this mark would not come back, and the part stands without it";
const OUTPUT_RECORD_UNWRITTEN =
  "an output line carries the retained output item, and this call writes none";
const CALL_INDEX = "the item index names no kept call item; the writer would render the call anew";
const BASE_FROM_TRAJECTORY =
  "the base instructions are the trajectory's; with none in it, the writer drops the kept record's";
const META_PROVIDER =
  "the provider is the agent's model's; with none there, the writer drops the kept record's";
const REMOVED_TURN =
  "the plan removes the turn context no item follows (an empty turn), the line and every key of it";
const USAGE_BEFORE_TURN =
  "no turn context precedes the usage line in the plan, so no turn carries the record's ids, which the writer settles from the turn active at its place";
const SURPLUS_METADATA =
  "a history metadata entry past the history's items; Codex holds the two lists to one length, and the writer settles one entry per item";
const USAGE_RECORD_UNWRITTEN =
  "a usage line carries the retained usage record, and this response writes none";
const BASE_BY_TEXT =
  "the reader marks a text that is the base instructions as the base part; this part carries no such mark, and would read back as it";
const DUPLICATE_ITEM_ID =
  "an item id another kept item of the document carries; the rollout indexes its items by id";
const DUPLICATE_RESPONSE_ID =
  "a response id another record of the document carries; the rollout indexes its usage records by it";
const RECORD_FAULT =
  "the retained record is not one the reader wrote, so nothing of it can go back as read";
const PART_RECORD_ITEM =
  "a content part's record names the item the part came from or the block it is, and this one names neither";
const NO_PART_RECORD = "the reader keeps no record on an output part or an action marker";
const RECORD_KIND =
  "the retained record is of another step kind than the step, so nothing of it can go back as read";
const ITEM_KINDS =
  "the retained record holds an item of a kind the step's kind does not keep, which would read back as a step of its own";
const TOOLS_ITEM_PLACE =
  "the retained additional_tools item reads back as a bare step of the harness's, so it fits the harness's step with no content alone";
const USAGE_ON_TURN =
  "the retained record carries a usage record, which the reader keeps on a response's record alone";
const USAGE_ATTACHES =
  "the reader gives a usage line to the response open before it while that response has none, so this kept line, placed inside a response before its usage record, would read back as that response's metrics and model, or split it";
const UNSPELLED =
  "holds a value JSON would give back changed (a negative zero, an integer past 2^53 - 1, a lone surrogate), and the record cannot stand without it";
const RESPONSE_ITEM_KINDS: readonly unknown[] = [
  "message",
  "reasoning",
  "function_call",
  "custom_tool_call",
];
const TOKEN_USAGE_RECORD = "token_usage_record";

/** What the rollout has a place for, per record kind; `extensions` means verbatim's namespace alone. */
const KEPT = {
  trajectory: ["start_time", ...OWN_HEADER, ...DERIVED_HEADER, "agent", "extensions"],
  agent: ["name", "version", "model", "system_instructions", "extensions"],
  agentModel: ["name", "provider", "extensions"],
  step: [
    "source",
    "start_time",
    "end_time",
    "content",
    "actions",
    "model",
    "metrics",
    "compaction",
    "extensions",
  ],
  stepModel: ["name", "extensions"],
  metrics: [
    "input_tokens",
    "output_tokens",
    "cache_read_tokens",
    "cache_write_tokens",
    "reasoning_tokens",
    "response_id",
    "extensions",
  ],
  compaction: ["summary", "extensions"],
  action: [
    "action_id",
    "name",
    "arguments",
    "output",
    "errored",
    "start_time",
    "end_time",
    "extensions",
  ],
  text: ["type", "text", "extensions"],
  reasoning: ["type", "reasoning", "extensions"],
  reasoningContent: ["text", "summarized", "signature"],
  image: ["type", "source", "extensions"],
  imageSource: ["digest", "uri", "media_type", "size_bytes"],
  marker: ["type", "action_id", "extensions"],
} as const satisfies Record<string, readonly string[]>;

/** The counts whose zero the usage object cannot tell from ATIF's absence. */
const CACHE_COUNTS = ["cache_read_tokens", "cache_write_tokens", "reasoning_tokens"] as const;

type Out = UnsupportedField[];

// The retained records, held to extension.schema.json and to what JSON gives back before anything reads them:
// heldStep reads every record on a step once, strips each that is not one the reader wrote, and notes its fault
// by the holder left, so every rule after it reads a validated record or none (plan.ts dereferences them as
// the writer does) and a stripped one is refused at its holder once the holder is known to stand.

/** The faults of the records heldStep stripped, by the holder as the rules read it. */
type Faults = ReadonlyMap<object, string>;

/** What the rules read a step by: the step held, the faults of the records stripped from it, the document's blobs. */
interface Read {
  readonly step: Step;
  readonly faults: Faults;
  readonly blobs: Blobs;
}

/** A step as the rules read it, with the faults of the records stripped from its parts and actions. */
interface Held {
  readonly step: Step;
  readonly faults: Faults;
}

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
// message, or one additional_tools item on the harness's step (the reader gives that item a bare step of the
// harness's; toolsBesideContent holds it to a step with no content left); the model's are its messages,
// reasoning, and calls, never an output, which would read back as a step of its own.
function stepRecordFault(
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
  if (kinds.length !== 1 || (kinds[0] !== "message" && kinds[0] !== "additional_tools")) {
    return ITEM_KINDS;
  }
  if (kinds[0] === "message") return undefined;

  return step.source === "system" ? undefined : TOOLS_ITEM_PLACE;
}

// A kept additional_tools item beside content that survives would be written beside a developer message and
// read back as a step of its own, so the record goes, judged on the content the drops leave.
function toolsBesideContent(step: Step, survivors: readonly ContentPart[]): boolean {
  const items = keptItemsOf(step);

  return items.length === 1 && items[0]?.item.type === "additional_tools" && survivors.length > 0;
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
  const fault = record === undefined ? undefined : stepRecordFault(own, record);
  if (fault === undefined) return own;

  refuseField(out, [...at, "extensions", VERBATIM_EXTENSION_NAMESPACE], fault);

  return unrecorded(own);
}

// A step as the rules read it: its own record held first (heldStepRecord), then its parts' and actions' records
// when the reader wrote them, else none, refused where the holder is checked and stands.
function heldStep(out: Out, given: Step, at: readonly FieldKey[]): Held {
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
function dropShiftedRecords(entry: WalkedStep, stepAt: readonly FieldKey[]): boolean {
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
function admitAssignments(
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
function lineEnds(reduced: Step): LineEnds {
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
function checkLineTimes(out: Out, step: Step, at: readonly FieldKey[], ends: LineEnds): void {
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
function checkStep(out: Out, read: Read, at: readonly FieldKey[]): Checked {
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
function checkpointWhole(step: Step): string | undefined {
  if (step.compaction === undefined || step.source !== "system") return undefined;

  const { summary } = step.compaction;
  if (summary === undefined) return NO_SUMMARY;

  return isSpelled(summary) ? undefined : `the summary ${UNSPELLED}`;
}

// Codex tells two responses apart by the usage record or the output between them: a response that would write
// neither (no metrics that survive, no call whose output survives), followed on the document the drops leave by
// another response, would read back as part of it, so it goes whole.
function apart(entry: WalkedStep, next: WalkedStep | undefined): boolean {
  const { step } = entry;
  if (step.source !== "agent" || next?.step.source !== "agent") return false;

  const counted = step.metrics !== undefined && metricsCarried(step.metrics);

  return !counted && entry.answered.length === 0;
}

// The source a step reads back with, as the reader derives it from the role the step is written with and its
// text: the model's by role; the developer's is the harness's; a user item is the harness's while its line
// retains no source and every part is a block by its opening or the base text, else the person's. A step that
// would read back as the other side's goes whole, since the rollout marks no author beside the role.
function readBackSource(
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
function baseByText(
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

// The line a part is written on: its own item's, else the step's kept message's.
function lineOf(step: Step, part: ContentPart): LineEnvelope | undefined {
  const items = keptItemsOf(step);
  const own = extensionOf<PartExtension>(part)?.item;
  const messageLine = items.find((kept) => kept.item.type === "message")?.line;

  return own === undefined ? messageLine : (items[own]?.line ?? messageLine);
}

function injectedKindOf(part: ContentPart): string | undefined {
  return extensionOf<PartExtension>(part)?.injected?.kind;
}

function marked(part: ContentPart): boolean {
  return injectedKindOf(part) === BASE_INSTRUCTIONS;
}

// Whether the reader gives a part's injected mark back, which it derives from the text alone: on a text it
// derives a mark from (derivable), the base mark when the text is the base text the file carries, another block's
// mark when the text opens that block.
function markGivenBack(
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

// Whether the reader derives a mark (a block's, or the base) from a part's text, the one notion the reader's
// injectedKind, the marks, and the base parts share: a text of the harness's or the person's step (an assistant
// message never), on a line retaining no source, written as an input_text element (`inputs`, the plan's).
function derivable(step: Step, part: ContentPart, inputs: ReadonlySet<ContentPart>): boolean {
  return (
    step.source !== "agent" &&
    part.type === "text" &&
    inputs.has(part) &&
    lineOf(step, part)?.metadata?.retained_source === undefined
  );
}

// The base part among the marked parts the writer can write as the base.
function basePartOf(parts: readonly ContentPart[]): ContentPart | undefined {
  return parts.find(marked);
}

// The base text the written session_meta carries, as the reader will read it: the first surviving base part's
// text, else the mirror.
function writtenBaseText(
  root: TrajectoryWithSteps,
  survivors: readonly ContentPart[],
): string | undefined {
  const part = basePartOf(survivors);

  return part?.type === "text" ? part.text : root.trajectory.agent.system_instructions;
}

// The agent's model: whole when the document writes no line that names it, when nothing in it has a field, or
// when its name or provider JSON would spell otherwise (the turn contexts and session_meta cannot name it), else
// its keys outside the table.
function checkAgentModel(
  out: Out,
  agent: AgentMetadata,
  at: readonly FieldKey[],
  modelLine: boolean,
): void {
  if (agent.model === undefined) return;

  if (!modelLine) {
    refuseField(out, [...at, "model"], NO_TURN_LINE);
    return;
  }
  if (allRefused(agent.model, KEPT.agentModel)) {
    refuseField(out, [...at, "model"], ALL_REFUSED);
    return;
  }
  if (![agent.model.name, agent.model.provider].every(isSpelled)) {
    refuseField(out, [...at, "model"], `the name or provider ${UNSPELLED}`);
    return;
  }

  refuseKeys(out, agent.model, KEPT.agentModel, [...at, "model"], AGENT_MODEL_ONLY);
  refuseNamespaces(out, agent.model, [...at, "model"]);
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
  if (rolloutStamp(start) === undefined) return UNNAMEABLE_START;

  return Date.parse(start) < EARLIEST_RESUMED_START_MS ? UNRESUMABLE_START : undefined;
}

// The thread's start is the trajectory's, else the first step's on the document the drops leave (`first`, the
// first surviving step): the file is named by its UTC day and clock, and Codex reads it back on resume; a start
// that fails either goes by its path.
function checkStart(
  out: Out,
  root: TrajectoryWithSteps,
  at: readonly FieldKey[],
  first: number | undefined,
): void {
  const own = root.trajectory.start_time;
  const ownRefusal = own === undefined ? undefined : startRefusal(own);
  if (ownRefusal !== undefined) refuseField(out, [...at, "start_time"], ownRefusal);
  if ((own !== undefined && ownRefusal === undefined) || first === undefined) return;

  const start = root.steps[first]?.start_time;
  const refusal = start === undefined ? undefined : startRefusal(start);
  if (refusal !== undefined) refuseField(out, [...at, "steps", first, "start_time"], refusal);
}

/** The root's kept rollout record, when the document has one the reader wrote. */
interface KeptRollout {
  readonly index: number;
  readonly data: TrajectoryExtension;
}

// The rollout record the writer reads: one the reader wrote (extension.schema.json), else the record goes whole
// and the writer renders afresh; a retained name of the file's shape whose stamp the binary's parser cannot take
// goes by its path, and a fresh name follows from the start.
function checkKeptRecord(out: Out, document: AtifTrajectory, id: string): KeptRollout | undefined {
  const index = document.extensions.findIndex((record) => isKeptRecord(record, id));
  const record: ExtensionRecord | undefined = document.extensions[index];
  if (record === undefined) return undefined;

  const at: FieldKey[] = ["extensions", index];
  const fault = recordFault("trajectory", record.extension.data);
  if (fault !== undefined) {
    refuseField(out, at, `${RECORD_FAULT} (${fault})`);
    return undefined;
  }

  const data = record.extension.data as unknown as TrajectoryExtension;
  const rollout = [...at, "extension", "data", "rollout"];
  if (data.rollout.file !== undefined && isUnlistableName(data.rollout.file)) {
    refuseField(out, [...rollout, "file"], UNLISTABLE_NAME);
  }

  return { index, data };
}

// The base instructions the file carries are the trajectory's: the first base part the drops leave, else the
// mirror; with neither, the writer drops the kept record's, so they go by their path.
function checkKeptBase(
  out: Out,
  rollout: KeptRollout | undefined,
  root: TrajectoryWithSteps,
  walked: readonly WalkedStep[],
): void {
  if (rollout === undefined || rollout.data.rollout.meta.payload.base_instructions === undefined) {
    return;
  }
  // The mirror as checkHeader leaves it: one JSON would spell otherwise is gone.
  const part = basePartOf(basePartsOf(walked));
  const mirror = root.trajectory.agent.system_instructions;
  if (part?.type === "text" || (mirror !== undefined && isSpelled(mirror))) return;

  const meta = ["extensions", rollout.index, "extension", "data", "rollout", "meta", "payload"];
  refuseField(out, [...meta, "base_instructions"], BASE_FROM_TRAJECTORY);
}

// The provider the file carries is the agent's model's: with none there once the drops are made, the writer
// drops the kept record's, so it goes by its path.
function checkKeptProvider(
  out: Out,
  rollout: KeptRollout | undefined,
  root: TrajectoryWithSteps,
  at: readonly FieldKey[],
): void {
  if (rollout?.data.rollout.meta.payload.model_provider === undefined) return;

  const gone = underNamed([...at, "agent", "model", "provider"], namedKeys(out));
  if (!gone && root.trajectory.agent.model?.provider !== undefined) return;

  const meta = ["extensions", rollout.index, "extension", "data", "rollout", "meta", "payload"];
  refuseField(out, [...meta, "model_provider"], META_PROVIDER);
}

// A usage record carries the ids of the turn active at its place: a kept context usage line that no turn context
// precedes in the plan (the empty turns gone) goes by its path. A kept step's own usage record always has one: a
// turn opens before a counted step outside every turn, and a step whose first kept line the lines before it
// passed is placed after it (the plan's displacement).
function checkUsageBeforeTurn(out: Out, rollout: KeptRollout | undefined, body: PlannedBody): void {
  if (rollout === undefined) return;

  const named = namedKeys(out);
  let turned = false;
  for (const line of body.plan.lines) {
    turned ||=
      line.kind === "turn_context" ||
      (line.kind === "context" && line.line.type === "turn_context");
    if (turned || line.kind !== "context" || line.line.type !== "token_usage_record") continue;

    const j = body.lines[line.index] ?? line.index;
    const at = ["extensions", rollout.index, "extension", "data", "rollout", "lines", j];
    if (!underNamed(at, named)) refuseField(out, at, USAGE_BEFORE_TURN);
  }
}

// A kept turn context no item follows goes with the empty turn (the plan's): the line goes by its own path, every
// key of it with it.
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
// id (a usage record's, a compaction's). A second holder of one, in document order, goes by its path: an item
// then goes id-less, a response takes a minted id as a fresh one does, a compaction's record renders afresh, a
// kept usage line of the rollout record goes.

function underNamed(keys: readonly FieldKey[], named: readonly (readonly FieldKey[])[]): boolean {
  return named.some(
    (prefix) => prefix.length <= keys.length && prefix.every((key, index) => key === keys[index]),
  );
}

// A holder named whole takes the paths beneath it (one judgment per holder): a path named under it before the
// holder's own judgment goes with it.
function refuseWhole(out: Out, keys: readonly FieldKey[], why: string): void {
  const under = (field: UnsupportedField) => {
    const own = fieldKeys(field.path);

    return own.length > keys.length && keys.every((key, index) => key === own[index]);
  };
  for (let i = out.length - 1; i >= 0; i -= 1) {
    if (under(out[i] as UnsupportedField)) out.splice(i, 1);
  }
  refuseField(out, keys, why);
}

function namedKeys(out: Out): FieldKey[][] {
  return out.map((field) => fieldKeys(field.path));
}

/** The ids seen so far, by what the rollout indexes them for. */
interface Seen {
  readonly items: Set<string>;
  readonly responses: Set<string>;
  readonly named: readonly (readonly FieldKey[])[];
}

// Register a key's holder: the second holder of one id goes by its path, unless a refusal already names it.
function once(
  out: Out,
  seen: Seen,
  id: unknown,
  keys: FieldKey[],
  set: Set<string>,
  why: string,
): void {
  allOnce(out, seen, [[id, set, why]], keys);
}

// The ids one step holds: its kept items' and outputs', its response's, its compaction's and its summary's.
function checkStepIds(out: Out, seen: Seen, step: Step, stepAt: readonly FieldKey[]): void {
  const own = [...stepAt, "extensions", VERBATIM_EXTENSION_NAMESPACE];
  for (const [k, item] of keptItemsOf(step).entries()) {
    once(
      out,
      seen,
      item.item.id,
      [...own, "items", k, "item", "id"],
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
  once(out, seen, step.metrics?.response_id, response, seen.responses, DUPLICATE_RESPONSE_ID);
  const compacted = extensionOf<StepExtension | CompactionExtension>(step);
  if (compacted !== undefined && "compacted" in compacted) {
    // A kept compaction claims two ids at once: its response id, and the id of a summary the builder keeps
    // (keptSummaryOf), since one a kept item carries would put two items under one id in the rebuilt history.
    // Either taken, the compaction goes whole and is built afresh with ids of its own, claiming neither.
    const claims: readonly (readonly [unknown, Set<string>, string])[] = [
      [compacted.compacted.payload.compaction_response_id, seen.responses, DUPLICATE_RESPONSE_ID],
      [keptSummaryOf(step)?.id, seen.items, DUPLICATE_ITEM_ID],
    ];
    allOnce(out, seen, claims, own);
  }
}

// Register one holder's ids together: the first taken refuses the holder whole and registers none of them.
function allOnce(
  out: Out,
  seen: Seen,
  claims: readonly (readonly [id: unknown, set: Set<string>, why: string])[],
  keys: FieldKey[],
): void {
  if (underNamed(keys, seen.named)) return;

  const spelled = claims.filter(
    (claim): claim is readonly [string, Set<string>, string] =>
      typeof claim[0] === "string" && claim[0] !== "",
  );
  const taken = spelled.find(([id, set]) => set.has(id));
  if (taken !== undefined) {
    refuseWhole(out, keys, taken[2]);
    return;
  }
  for (const [id, set] of spelled) set.add(id);
}

function checkUniqueIds(
  out: Out,
  walked: readonly WalkedStep[],
  at: readonly FieldKey[],
  kept: readonly number[],
  rollout: KeptRollout | undefined,
): void {
  const seen: Seen = { items: new Set(), responses: new Set(), named: namedKeys(out) };
  for (const position of kept) {
    checkStepIds(out, seen, (walked[position] as WalkedStep).step, [...at, "steps", position]);
  }
  if (rollout === undefined) return;

  for (const [j, line] of rollout.data.rollout.lines.entries()) {
    if (line.type !== TOKEN_USAGE_RECORD) continue;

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

function checkHeader(out: Out, root: TrajectoryWithSteps, at: readonly FieldKey[]): void {
  refuseKeys(out, root.trajectory, KEPT.trajectory, at, NO_FIELD);
  refuseNamespaces(out, root.trajectory, at);
  refuseKeys(out, root.trajectory.agent, KEPT.agent, [...at, "agent"], NO_FIELD);
  refuseNamespaces(out, root.trajectory.agent, [...at, "agent"]);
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

/**
 * One pass of the walk: every field it refuses, and the model of the document those drops leave, which every
 * turn context and usage record names; none when the document writes neither line.
 */
export interface Admission {
  readonly fields: UnsupportedField[];
  readonly model: string | undefined;
}

// A walked step: the step as the rules read it (`read`, with the faults of the records stripped from it), the
// refusals of holding its records and of its own rules, held back until the rules judged over every step have
// run, the parts that survive them, the calls whose output line is written, the content indexes of the survivors
// that would read back as the base part, and why the step goes whole when it does. The step, its rules, and what
// survives them are set again when its record goes late (dropToolsRecord).
interface WalkedStep {
  readonly position: number;
  read: Read;
  step: Step;
  readonly held: Out;
  rules: Out;
  survivors: ContentPart[];
  answered: readonly Action[];
  byText: number[];
  mismarked: number[];
  whole?: string;
}

// The steps as walked: a compaction with no summary it can write goes whole; every other step is read with its
// records held, then held to its own rules.
function walkSteps(root: TrajectoryWithSteps, at: readonly FieldKey[], blobs: Blobs): WalkedStep[] {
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
      answered: [],
      byText: [],
      mismarked: [],
    };
    if (whole !== undefined) {
      return { ...bare, read: { step: given, faults: new Map(), blobs }, whole };
    }

    const read: Read = { ...heldStep(held, given, stepAt), blobs };
    const rules: Out = [];

    return { ...bare, read, step: read.step, rules, ...checkStep(rules, read, stepAt) };
  });
}

// The injected marks the reader would not give back (markGivenBack), by the content index of their parts.
function mismarkedParts(
  step: Step,
  left: readonly (readonly [ContentPart, number])[],
  text: string | undefined,
): number[] {
  const inputs = inputTexts({ ...step, content: left.map(([part]) => part) });

  return left.flatMap(([part, index]) =>
    injectedKindOf(part) !== undefined && !markGivenBack(step, part, text, inputs) ? [index] : [],
  );
}

// The survivors with the content position each stands at: they stand in content order, and a part is judged by
// its position, never by identity (an edit may place one part object twice).
function survivorPositions(
  content: readonly ContentPart[],
  survivors: readonly ContentPart[],
): (readonly [ContentPart, number])[] {
  let next = 0;

  return content.flatMap((part, index): (readonly [ContentPart, number])[] => {
    if (survivors[next] !== part) return [];

    next += 1;

    return [[part, index]];
  });
}

/** The marked base parts whose mark the reader derives (derivable), of the standing steps, in step order: the base parts the writer can write as the base. */
function basePartsOf(entries: readonly WalkedStep[]): ContentPart[] {
  return entries.flatMap((entry) => {
    if (entry.whole !== undefined) return [];

    const inputs = inputTexts({ ...entry.step, content: entry.survivors });

    return entry.survivors.filter((part) => marked(part) && derivable(entry.step, part, inputs));
  });
}

/** The parts a step keeps under a base text: its survivors less those that would read back as the base part, each part whose mark the reader would not give back (mismarkedParts) as the drop of the mark leaves it. */
function keptUnder(
  entry: WalkedStep,
  text: string | undefined,
): { readonly byText: number[]; readonly mismarked: number[]; readonly kept: ContentPart[] } {
  const content = entry.step.content ?? [];
  // The plan binds a text to a kept element by its content and its place, never by identity, so a drop may
  // re-pair the parts left: the parts that read back as the base part are taken until none is left, and the
  // marks are judged on what stands then, which is what the writer renders.
  const byText: number[] = [];
  let left = survivorPositions(content, entry.survivors);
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
function goesBySource(entry: WalkedStep, text: string | undefined, note: boolean): boolean {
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
  walked: WalkedStep[],
  root: TrajectoryWithSteps,
): { readonly text: string | undefined; readonly marked: boolean } {
  let marked = false;
  for (;;) {
    const standing = walked.filter((entry) => entry.whole === undefined);
    const parts = basePartsOf(standing);
    const text = writtenBaseText(root, parts);
    const part = basePartOf(parts);
    const entry = standing.find((own) => part !== undefined && own.survivors.includes(part));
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

// A kept additional_tools item beside content the drops leave (the parts that would read back as the base part
// among them gone) takes the step's record: the step is read without it, and its own rules run again.
function dropToolsRecord(entry: WalkedStep, stepAt: readonly FieldKey[]): boolean {
  const content = entry.step.content ?? [];
  const kept = entry.survivors.filter((part) => !entry.byText.includes(content.indexOf(part)));
  if (!toolsBesideContent(entry.step, kept)) return false;

  refuseWhole(
    entry.held,
    [...stepAt, "extensions", VERBATIM_EXTENSION_NAMESPACE],
    TOOLS_ITEM_PLACE,
  );
  entry.read = { ...entry.read, step: unrecorded(entry.step) };
  entry.step = entry.read.step;
  entry.rules = [];
  Object.assign(entry, checkStep(entry.rules, entry.read, stepAt));

  return true;
}

// The base text is settled first; then a step goes whole when its role and the text left would read back as the
// other side's, a response goes whole when the next step the drops leave is a response the store could not tell
// it from, a kept additional_tools item beside content left takes its step's record, and a kept call the
// assignments shift loses its record; a step gone changes what stands, so the marking runs until no step goes
// and no record goes, and a step gone stays gone.
function markWhole(walked: WalkedStep[], root: TrajectoryWithSteps, at: readonly FieldKey[]): void {
  const standing = () => walked.filter((entry) => entry.whole === undefined);
  // Mark the standing steps `reason` names whole; whether any went.
  const mark = (
    reason: (entry: WalkedStep, index: number, left: WalkedStep[]) => string | undefined,
  ) =>
    standing().reduce((went, entry, index, left) => {
      const why = reason(entry, index, left);
      if (why === undefined) return went;

      entry.whole = why;

      return true;
    }, false);
  let gone = true;
  while (gone) {
    const settled = settleBaseText(walked, root);
    const bySource = mark((entry) =>
      goesBySource(entry, settled.text, true) ? SOURCE_BY_TEXT : undefined,
    );
    const byNext = mark((entry, index, left) =>
      apart(entry, left[index + 1]) ? TELLS_APART : undefined,
    );
    const byRecord = standing().filter((entry) =>
      dropToolsRecord(entry, [...at, "steps", entry.position]),
    );
    const byShift = standing().filter((entry) =>
      dropShiftedRecords(entry, [...at, "steps", entry.position]),
    );
    gone = settled.marked || bySource || byNext || byRecord.length > 0 || byShift.length > 0;
  }
}

// The times a standing step's lines carry, judged on the document every other drop leaves (`left`, whose steps
// are the kept ones in order): the start and the end the drops leave it, against the lines the plan gives it; a
// checkpoint's one line carries its start, so an end that differs has no line.
function checkTimes(
  out: Out,
  left: AtifTrajectory,
  kept: readonly number[],
  at: readonly FieldKey[],
): void {
  const steps = rootTrajectory(left).steps;
  for (const [index, position] of kept.entries()) {
    const step = steps[index];
    if (step === undefined) continue;

    const checkpoint = step.compaction !== undefined && step.source === "system";
    const ends = checkpoint ? { first: undefined, last: undefined, count: 1 } : lineEnds(step);
    checkLineTimes(out, step, [...at, "steps", position], ends);
  }
}

// Emit each step's refusals: a whole step names nothing beneath it; a step that stays names its own, a part that
// would read back as the base part by its path (the content whole when every survivor would, as the empty list
// left would read back as none), with nothing of its own named under a part so refused, and a base mark the
// writer cannot write by the mark's path, its part standing. Returns the positions of the steps that stay.
function admitSteps(out: Out, at: readonly FieldKey[], walked: readonly WalkedStep[]): number[] {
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
    const own = merged.filter((_field, i) =>
      ownKeys.every(
        (other, j) =>
          j === i ||
          other.length >= (ownKeys[i] as FieldKey[]).length ||
          !other.every((key, k) => key === (ownKeys[i] as FieldKey[])[k]),
      ),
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

// The document the drops so far leave: less every field the pass named, and the containers the drops empty with
// them.
function reduced(document: AtifTrajectory, out: Out): AtifTrajectory {
  return withoutFields(
    document,
    foldEmptied(document, out).map((field) => field.path),
  );
}

/** The plan of the body the drops so far leave, and the given index of each context line the plan reads. */
interface PlannedBody {
  readonly plan: Plan;
  readonly lines: readonly number[];
}

// The body as the writer would plan it for the document the drops so far leave: its steps beside the kept
// context lines left, each line's given index kept for the paths the plan names.
function plannedBody(
  document: AtifTrajectory,
  out: Out,
  rollout: KeptRollout | undefined,
  id: string,
): PlannedBody {
  const left = reduced(document, out);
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

  return { plan: planLines(rootTrajectory(left).steps, context), lines };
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
 * namespace's path. Exported for the differential, which holds the writer to the same declaration.
 */
export function recordWritten(document: AtifTrajectory): (holder: readonly FieldKey[]) => boolean {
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

/**
 * Every field of the document the rollout has no place for, in document order: the root trajectory's header and
 * agent, its steps with their parts and actions (an image by digest held to `blobs`), the mirror of the base
 * step as the drops leave it, every other trajectory record whole, and the kept usage lines the written file
 * would give to a response; with them, the model the document those drops leave names, which every turn context
 * and usage record carries.
 *
 * @throws {UnwritableDocumentError} the document holds no trajectory, or names no model once the fields named
 * are dropped
 */
export function admission(document: AtifTrajectory, blobs: Blobs): Admission {
  const out: Out = [];
  const root = rootTrajectory(document);
  const at = trajectoryKeys(document, document.trajectories.indexOf(root));
  checkHeader(out, root, at);
  const walked = walkSteps(root, at, blobs);
  markWhole(walked, root, at);
  const kept = admitSteps(out, at, walked);
  checkMirror(out, root, basePartsOf(walked), at);
  checkStart(out, root, at, kept[0]);
  for (const [index, entry] of document.trajectories.entries()) {
    if (entry !== root) refuseField(out, ["trajectories", index], ONE_THREAD);
  }
  // The writer reads the first rollout record of the root; a second one is a record it does not read.
  let read = false;
  refuseDocumentRecords(out, document, (record) => {
    if (read || !isKeptRecord(record, root.trajectory_id)) return false;
    read = true;

    return true;
  });
  const rollout = checkKeptRecord(out, document, root.trajectory_id);
  checkKeptBase(out, rollout, root, walked);
  checkUniqueIds(out, walked, at, kept, rollout);
  // The plan reads the document less every drop so far, a record refused for the id it carries included.
  const body = plannedBody(document, out, rollout, root.trajectory_id);
  const modelLine = writesTurnContext(body.plan);
  checkAgentModel(out, root.trajectory.agent, [...at, "agent"], modelLine);
  checkKeptProvider(out, rollout, root, at);
  if (rollout !== undefined) checkUsageLines(out, rollout, body);
  checkUsageBeforeTurn(out, rollout, body);
  checkRemovedLines(out, rollout, body);
  refuseEncoding(out, document, { strings: "wellFormed" });
  refuseUnwrittenNamespace(out, document, recordWritten(document));
  // A step's times are judged last, on the start and end the other drops leave it.
  checkTimes(out, reduced(document, out), kept, at);
  refuseDerived(out, document);
  const left = withoutFields(
    document,
    out.map((field) => field.path),
  );

  return { fields: out, model: modelLine ? requiredModel(left) : undefined };
}

/** The fields of one pass alone, the walk as the shared helper and the tests run it. */
export function unsupportedFields(document: AtifTrajectory, blobs: Blobs): UnsupportedField[] {
  return admission(document, blobs).fields;
}

/** The store's walk: this plug-in's admission over the document and its blobs, its fields alone. */
export const walk: SessionWalk = (document) =>
  unsupportedFields(document.trajectory, document.blobs);
