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
  MediaPart,
  Step,
  Trajectory,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE, verbatimExtension } from "../../../atif/document/records.ts";
import { isJsonObject, type JsonObject } from "../../../shared/json.ts";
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
  trajectoryKeys,
  type UnsupportedField,
  withoutFields,
} from "../../contract/records.ts";
import {
  type ApiRequestShapeRow,
  type Attachment,
  type Block,
  COMPACT_SUMMARY_KIND,
  HARNESS_NAME,
  META_KIND,
  NAMESPACE_KEYS,
  type RenderedFragment,
  type RowEntry,
  type RowRecord,
  STORE_VERSION,
  type StoreRow,
  type TrajectoryRecord,
} from "../harness/records.ts";
import {
  BUILT_KEYS,
  blockIdentities,
  type FragmentSlot,
  fitsFragments,
  fragmentSlots,
  identityBlocksOf,
  injectedKindOf,
  injectedOf,
  partKindOf,
} from "../store/parts.ts";
import {
  checkIdentities,
  DUPLICATE_ROWS,
  FileUuids,
  isSidechainOf,
  type Refused,
  refusedOf,
  refuseWhole,
  underPath,
} from "./identities.ts";
import { environmentOf, systemInstructionsOf, toolDefinitionOf } from "./read.ts";
import {
  partRecordFault,
  type RecordKind,
  recordFault,
  recordKeys,
  recordOf,
  recordOfAction,
  recordOfTrajectory,
  rowKindOf,
  sidechainDestination,
  trajectoryRecordFault,
  turnRowOf,
} from "./retained.ts";

const SUBAGENT_REASON = "subagent";
const SHAPE_ROW = "api-request-shape";
const ENVIRONMENT_ATTACHMENT = "environment";
const RESULT_BLOCK = "tool_result";
const NAMESPACE = VERBATIM_EXTENSION_NAMESPACE;

// The reason each rule gives, in the words the refusal carries.
const NO_FIELD = "no row of the store has a field for it";
const RESPONSE_ONLY = "only a response row holds it";
const ONE_TIME = "a row that is no response carries one time, read as the step's start";
const ALL_REFUSED = "none of its keys has a field, so the record goes whole";
const NOT_HARNESS =
  "a compaction is the harness's own boundary row, never a person's or the model's step";
const BOUNDARY_ONLY = "a compaction's boundary row and summary row hold the summary alone";
const NO_BLOCK_LEFT =
  "a response row holds at least one block, and none of this step's would survive";
const RECORDED_USAGE =
  "a recorded response row writes input_tokens and output_tokens from the step, and this step's metrics would carry no value for one of them";
const NO_ACTION = "names no action of its step";
const SECOND_MARKER =
  "names a call another marker of the step already names; the reader gives one call per block, so a second block is a second call";
const UNNAMED_ACTION =
  "no part of the step names it, and the reader gives a part for every block it writes; name it with a marker";
const NO_NAMED_ACTION =
  "no part of the step names any of them, and the reader gives a part for every block it writes; name each with a marker";
const ACTION_ORDER =
  "the reader gives the calls back in the order of their markers in the content, and this list orders them otherwise, so the calls go with their markers";
const OUTPUT_MARKER = "a result's content holds no call, so a marker in it has no block";
const UNANSWERED_RESULT =
  "a result row carries the flag and the end, and a call without an output writes no result row";
const FALSE_FLAG =
  "a result row carries is_error only when the call errored, so a false flag reads back as absent";
const ONE_ROW_END =
  "the response's one row carries one time, which reads back as its start and its end alike";
const RESULT_END =
  "the step's last row is a result at its own end, which the reader gives back as the step's end";
const NO_SUCH_CALL =
  "names a call the session does not make; a sidechain's meta file names the call that spawned it";
const UNDERIVED_STEP =
  "the reader derives it from the step holding the parent action, and this sidechain hangs on no call the session makes";
const DERIVED_STEP =
  "the reader derives it from the step holding the parent action, which is another step";
const BELOW_CACHE =
  "input_tokens is below the cached counts, and the row's uncached input cannot be negative";
const COUNTS_MISSING =
  "a response row writes input_tokens and output_tokens, and this record lacks one, so a zero would stand in; the record goes whole";
const NAMELESS_MODEL =
  "a response row writes a model by its name, and this record names none, so it goes whole";
const NO_MODEL =
  "an agent step names no model and the trajectory names none; name one on agent.model";
const NO_STEP =
  "a session file holds at least one row, and this trajectory has no step left to write";
const ZERO_COUNT =
  "a zero cache or reasoning count reads back as absent; name no count or a positive one";
const BOUNDARY_FIELDS =
  "a boundary row writes the compaction's trigger, tokens_before, and tokens_after; this one lacks one, so the step has no row";
const NO_BLOCK = "has no block in the Messages API";
const NO_DIGEST =
  "a media block carries its bytes from the document's blob, which only a digest names";
const NO_BLOB = "names a digest no blob of the document has, and a media block carries the bytes";
const BLOB_SIZE = "is not the size of the blob the digest names, which the reader gives back";
const EMPTY_REASONING =
  "a thinking block carries its text, and this part names none, so it would read back as an empty text";
const TYPELESS_DATA =
  "the reader keeps a block by its type, and this payload names none, so the row would not read back";
const RESULT_ROW_OPENING =
  "a person's row opening with a tool_result block is read as a result row, which names no call of this step";
const EMPTY_LIST = "an empty list the row cannot tell from none; the reader gives none";
const FROM_SHAPE_ROW =
  "the store's api-request-shape row says what the harness sent, and the writer carries that row, not the field";
const FROM_ENVIRONMENT_ROW =
  "the store's environment attachment says it, and the writer carries that row, not the field";
const FROM_LAST_RESPONSE =
  "the reader gives the agent's model as the last response's, and this record names another, or no response writes one";
const FROM_FIRST_STEP =
  "the reader gives the trajectory's start as its first step's, and this one differs";
const ONE_ENVIRONMENT = "the store records one environment, the session's";
const NOT_SIDECHAIN = "a session holds its own sidechains alone";
const SIDECHAIN_REASON = "a sidechain's reason is subagent, which the reader gives it";
const UNRENDERED = "attachment renders nothing, so it takes no content";
const LAYOUT_UNFILLED =
  "attachment renders its parts in its record's fragments, a text per bare string and a block per block of its kind, which the parts left do not fill";
const BLOCK_TEXT_EXTRAS =
  "a text rendered as a block reads back with the block's type in its extras, so one left without extras would not come back as given";
const RENDERED_UNFILLED =
  "the fragments render parts the step leaves none for, so the row writes unrendered";
const EMPTY_ARGUMENTS =
  "an empty arguments object the block cannot tell from none; the reader gives none";
const SUMMARY_FOLDED =
  "the reader folds a compact summary row after a boundary into that compaction, which names no summary; give the compaction its summary";
const RESULT_LINE =
  "its result row's line is not past the row holding its call, and the writer lays the rows out by line";
const SUMMARY_ROW_UNWRITTEN =
  "the compaction names no summary, so its summary row is not written: the retained entry goes by its path and the boundary row stands alone";
const RESULT_UNHELD =
  "its result row's line stands after the row holding its call, which no retained row of the step holds, so the writer lays the result after the response rendered anew";
const RECORD_ENCODING = "the retained record holds a value no store's encoding gives back as given";
const UNWRITTEN_RECORD =
  "the call writes no result row (no output, or none of its parts stands), so its retained record would be lost in silence; without the record a result writes fresh";
const BUILT_KEY =
  "the block takes this field from the part, so the reader gives the part's back, not this one";
const BARE_BLOCK =
  "a data part's block is written as given and read back bare, so nothing under its namespace comes back";
const MAIN_META =
  "a sidechain's meta rides beside its transcript; the session has no meta file, so its record carries none";
const MARK_NOT_CARRIED =
  "the row this step writes carries no such mark back: the reader gives the row's own kind to a system step's text, and none to any other";
const SOURCE_EXTRAS =
  "a media source's extras ride beside its digest as an object with a key; anything else the writer drops";
const STRING_FRAGMENT =
  "the attachment rendered its text as a bare string, which carries no extras";
const META_UNLINKED =
  "the meta file names the call that spawned the sidechain; with no such call standing the sidechain writes none, so its retained meta would be lost";
const HARNESS_KEY =
  "the namespace's harness names the reader by name and version alone, and no row has a field for this key";
const HARNESS_VALUE =
  "the namespace's harness names the reader that wrote the record, claude-code at its store version; the reader gives its own back, so another is refused";
const EMPTY_EXTRAS =
  "the reader never writes empty extras: a block with no key beyond the part's own gives none";
const TEXT_EXTRAS_TYPE =
  "a text's extras carry the block's own keys as the reader writes them, its type text among them; without it, or with another, the reader would give its own";
const NAMESPACE_KEY =
  "verbatim's namespace holds what the reader wrote there (a record, a trajectory's harness), and no row has a field for this key";
const META_LINK =
  "the meta file names the call that spawned the sidechain from parent_action_id, which the reader takes the link back from; this record names another, so it goes whole";
const NO_DESTINATION =
  "no record places its transcript, and its id carries a path separator, so it names none under the session folder's subagents/; the sidechain has no file";
// Claude Code's JSONL keeps a lone surrogate as its escape, so only numbers are held to the encoding.
const LIMITS = { strings: "any" } as const;

/** What the rows have a place for, per record kind; `extensions` means verbatim's namespace alone. */
const KEPT = {
  trajectory: [
    "start_time",
    ...OWN_HEADER,
    ...DERIVED_HEADER,
    "agent",
    "environments",
    "extensions",
  ],
  sidechain: ["parent_trajectory_id", "parent_reason", "parent_action_id", "parent_step_id"],
  agent: ["name", "version", "model", "system_instructions", "tools", "extensions"],
  model: ["name", "extensions"],
  environment: ["cwd", "os", "os_version", "shell", "extensions"],
  step: [
    "source",
    "start_time",
    "end_time",
    "model",
    "stop_reason",
    "metrics",
    "compaction",
    "content",
    "actions",
    "extensions",
  ],
  metrics: [
    "input_tokens",
    "output_tokens",
    "cache_read_tokens",
    "cache_write_tokens",
    "reasoning_tokens",
    "response_id",
    "extensions",
  ],
  compaction: ["trigger", "tokens_before", "tokens_after", "summary", "extensions"],
  action: ["action_id", "name", "arguments", "errored", "output", "end_time", "extensions"],
  text: ["type", "text", "extensions"],
  reasoning: ["type", "reasoning", "extensions"],
  reasoningContent: ["text", "signature"],
  media: ["type", "source", "extensions"],
  mediaSource: ["digest", "media_type", "size_bytes"],
  marker: ["type", "action_id", "extensions"],
  data: ["type", "data", "extensions"],
} as const satisfies Record<string, readonly string[]>;

/**
 * What a part's payload may hold, by the part's kind: the keys the reader gives back there, and under `extras` the
 * block fields the writer takes from the part itself (the reader gives the part's back, never these); a data part's
 * block goes as given and comes back bare, so its payload holds nothing.
 */
const PART_PAYLOADS: Readonly<
  Record<
    ContentPart["type"],
    { readonly keys: readonly string[]; readonly built: readonly string[] }
  >
> = {
  text: { keys: ["extras", "injected"], built: BUILT_KEYS.text },
  reasoning: { keys: ["extras"], built: BUILT_KEYS.reasoning },
  image: { keys: ["extras"], built: BUILT_KEYS.image },
  document: { keys: ["extras"], built: BUILT_KEYS.document },
  action: { keys: ["extras"], built: BUILT_KEYS.action },
  data: { keys: [], built: [] },
  audio: { keys: [], built: [] },
  video: { keys: [], built: [] },
};
/**
 * The holders the reader writes verbatim's namespace at, by their keys past the trajectory record with every index
 * as `#`: the header, a step, a part of its content, a call, and a part of the call's output.
 */
const WRITTEN_HOLDERS: ReadonlySet<string> = new Set([
  "trajectory",
  "steps.#",
  "steps.#.content.#",
  "steps.#.actions.#",
  "steps.#.actions.#.output.#",
]);
/** The harness the reader names under the namespace on every trajectory, which no document may name otherwise. */
const READER = { name: HARNESS_NAME, version: STORE_VERSION };
/** The environment fields the attachment's snapshot answers for, beside the cwd, which a document may not contradict. */
const ENVIRONMENT_FIELDS = ["cwd", "os", "os_version", "shell"] as const;
/** The counts a response row always writes, so a response's metrics carry both or none. */
const USAGE_COUNTS = ["input_tokens", "output_tokens"] as const;
/** The counts a boundary row always writes, so a compaction carries both or has no row. */
const BOUNDARY_COUNTS = ["tokens_before", "tokens_after"] as const;
/** The counts the row writes as the uncached input's complement, which the input must cover. */
const CACHE_COUNTS = ["cache_read_tokens", "cache_write_tokens"] as const;
/** The counts whose zero the usage object cannot tell from absence. */
const ZERO_COUNTS = [...CACHE_COUNTS, "reasoning_tokens"] as const;
/** The fields a result row carries for its call, which a call without a result writes nowhere. */
const RESULT_FIELDS = ["errored", "end_time"] as const;

type Out = UnsupportedField[];

/**
 * A call as the rows will hold it, and the file line its result row sits at: its recorded line, or past every
 * recorded line where the writer adds a fresh one at the step's last recorded row.
 */
interface Call {
  readonly action: Action;
  readonly line: number;
}

/** The step's surviving parts and calls once its rules ran: what the rows will hold, which the end rule reads. */
interface Surviving {
  readonly parts: readonly ContentPart[];
  readonly calls: readonly Call[];
}

/**
 * Where a response's end comes from on read back: a row of its own standing last carries the step's end as given;
 * else the last result row's time, unknown where neither the step nor its call names one (the chain's then).
 */
type EndSource =
  { readonly carried: true } | { readonly carried: false; readonly time: string | undefined };

function recordKindOf(step: Step): RecordKind {
  if (step.source === "agent") return "response";
  if (step.source === "user") return "person";

  return step.compaction === undefined ? "harness" : "compaction";
}

/** Every leaf the shared encoding check names on the document as given, by its path. */
type Faults = ReadonlyMap<string, string>;

/**
 * What one walk carries beside the document: the bytes its media parts name, the encoding's findings, and for
 * the file under judgment the uuids its rows have taken and the sidechain's id its rows carry (none on the main
 * trajectory).
 */
interface Walk {
  readonly blobs: Blobs;
  readonly faults: Faults;
  readonly uuids: FileUuids;
  readonly agentId: string | undefined;
}

// Whether the reader writes verbatim's namespace at a holder (its keys from `trajectories` down), so a payload
// anywhere else is the shared rule's to refuse at the namespace.
function writesNamespace(holder: readonly FieldKey[]): boolean {
  const shape = holder
    .slice(2)
    .map((key) => (typeof key === "number" ? "#" : key))
    .join(".");

  return WRITTEN_HOLDERS.has(shape);
}

// A key under verbatim's namespace past the ones the reader writes there has no row to go to and would be dropped
// in silence, so it is refused by its own path; an empty payload is the shared leaf walk's to name.
function refuseNamespaceKeys(
  out: Out,
  owner: { readonly extensions?: Readonly<Record<string, unknown>> },
  at: readonly FieldKey[],
  kept: readonly string[],
): void {
  const payload = owner.extensions?.[NAMESPACE];
  if (!isJsonObject(payload)) return;

  for (const key of Object.keys(payload)) {
    if (!kept.includes(key)) refuseField(out, [...at, "extensions", NAMESPACE, key], NAMESPACE_KEY);
  }
}

// Why a retained record at `recordAt` goes whole: a fault in its shape, else a leaf of its own the encoding would
// change, named here so the leaf check never names one under a record that stands.
function recordRefusal(
  fault: string | undefined,
  recordAt: readonly FieldKey[],
  faults: Faults,
): string | undefined {
  if (fault !== undefined)
    return `the retained record is not the shape the reader wrote (${fault})`;

  const prefix = fieldPath(...recordAt);
  for (const [path, why] of faults) {
    if (path.startsWith(`${prefix}.`) || path.startsWith(`${prefix}[`)) {
      return `${RECORD_ENCODING} (${path.slice(prefix.length + 1)}: ${why})`;
    }
  }

  return undefined;
}

// A step's or a call's retained record as the writer may trust it: the record as read, or nothing once it was
// refused whole (out of shape, or failing the rule `also` holds it to), the step then written fresh from the ATIF.
function retained(
  out: Out,
  record: unknown,
  kind: RecordKind,
  at: readonly FieldKey[],
  walk: Walk,
  also?: (record: RowRecord) => string | undefined,
): RowRecord | undefined {
  if (record === undefined) return undefined;

  const { faults, agentId } = walk;
  const shape = recordRefusal(recordFault(record, kind, agentId), recordKeys(at), faults);
  const why = shape ?? also?.(record as RowRecord);
  if (why === undefined) return record as RowRecord;

  refuseField(out, recordKeys(at), why);

  return undefined;
}

// A record whose rows the file will write claims their uuids; one under uuids the file already has goes whole,
// taking what the rules before named under it, its rows then written fresh. A record whose rows are never written (an unanswered call's) claims nothing.
function claimed(
  out: Out,
  record: RowRecord | undefined,
  at: readonly FieldKey[],
  walk: Walk,
): RowRecord | undefined {
  if (record === undefined || walk.uuids.claim(record)) return record;

  refuseWhole(out, recordKeys(at), DUPLICATE_ROWS);

  return undefined;
}

// A compaction naming no summary writes its boundary row alone, so a retained summary entry (the row the reader
// read the summary from, with the rows before it) goes by its path, and the record kept is the boundary's entry,
// the one whose uuid the file will take.
function withoutUnwrittenSummary(
  out: Out,
  step: Step,
  record: RowRecord | undefined,
  at: readonly FieldKey[],
): RowRecord | undefined {
  const summaryless = step.source === "system" && step.compaction?.summary === undefined;
  if (record === undefined || step.compaction === undefined || !summaryless) return record;
  if (record.entries.length < 2) return record;

  refuseField(out, [...recordKeys(at), "entries", 1], SUMMARY_ROW_UNWRITTEN);

  return { ...record, entries: record.entries.slice(0, 1) };
}

// A trajectory's retained record as the writer may trust it, or nothing once it was refused whole.
function retainedOfTrajectory(
  out: Out,
  header: Trajectory,
  at: readonly FieldKey[],
  sidechain: boolean,
  faults: Faults,
): TrajectoryRecord | undefined {
  const record = verbatimExtension("trajectory", header)?.record;
  if (record === undefined) return undefined;

  const why = recordRefusal(trajectoryRecordFault(record, sidechain), recordKeys(at), faults);
  if (why === undefined) return record as unknown as TrajectoryRecord;

  refuseField(out, recordKeys(at), why);

  return undefined;
}

// A media block carries its bytes from the document's blob, which only a digest names, at the blob's own size; a
// part without a digest, or naming one the document does not hold, goes whole.
function checkMedia(out: Out, part: MediaPart, at: readonly FieldKey[], blobs: Blobs): boolean {
  const { digest, size_bytes } = part.source;
  const bytes = digest === undefined ? undefined : blobs.get(digest);
  if (bytes === undefined) {
    refuseField(out, at, digest === undefined ? NO_DIGEST : NO_BLOB);
    return false;
  }

  refuseKeys(out, part, KEPT.media, at, NO_FIELD);
  refuseKeys(out, part.source, KEPT.mediaSource, [...at, "source"], NO_FIELD);
  if (size_bytes !== undefined && size_bytes !== bytes.byteLength) {
    refuseField(out, [...at, "source", "size_bytes"], BLOB_SIZE);
  }
  refuseNamespaces(out, part, at);

  return true;
}

// A marker names one of `actions`, the step's own, once, or goes whole.
function checkMarker(
  out: Out,
  part: ContentPart & { readonly type: "action" },
  actions: readonly Action[],
  named: ReadonlySet<string>,
  at: readonly FieldKey[],
): boolean {
  if (!actions.some((action) => action.action_id === part.action_id)) {
    refuseField(out, at, NO_ACTION);
    return false;
  }
  if (named.has(part.action_id)) {
    refuseField(out, at, SECOND_MARKER);
    return false;
  }

  refuseKeys(out, part, KEPT.marker, at, NO_FIELD);
  refuseNamespaces(out, part, at);

  return true;
}

// A data part is the block it holds, written verbatim: one the reader keeps whole, by a type it does not map to a
// part of its own; a payload the reader would read as another kind, or not at all, goes whole.
function checkData(
  out: Out,
  part: ContentPart & { readonly type: "data" },
  at: readonly FieldKey[],
): boolean {
  if (typeof part.data.type !== "string") {
    refuseField(out, at, TYPELESS_DATA);
    return false;
  }

  const kind = partKindOf(part.data as Block);
  if (kind !== "data") {
    refuseField(
      out,
      at,
      `its payload is a block the reader gives back as a ${kind} part; give it as one`,
    );
    return false;
  }

  refuseKeys(out, part, KEPT.data, at, NO_FIELD);
  refuseNamespaces(out, part, at);

  return true;
}

/**
 * What a part is judged against: the step's calls and the ones its markers already named (a marker names one),
 * and the document's blobs (a media part names one).
 */
interface PartContext {
  readonly actions: readonly Action[];
  readonly named: ReadonlySet<string>;
  readonly blobs: Blobs;
}

// The part by its block's rule: its keys outside the table, or whole where the Messages API has no block for it.
function checkPartKind(
  out: Out,
  part: ContentPart,
  at: readonly FieldKey[],
  { actions, named, blobs }: PartContext,
): boolean {
  if (part.type === "text") {
    refuseKeys(out, part, KEPT.text, at, NO_FIELD);
  } else if (part.type === "reasoning") {
    if (part.reasoning.text === undefined) {
      refuseField(out, at, EMPTY_REASONING);
      return false;
    }

    refuseKeys(out, part, KEPT.reasoning, at, NO_FIELD);
    refuseKeys(out, part.reasoning, KEPT.reasoningContent, [...at, "reasoning"], NO_FIELD);
  } else if (part.type === "image" || part.type === "document") {
    return checkMedia(out, part, at, blobs);
  } else if (part.type === "action") {
    return checkMarker(out, part, actions, named, at);
  } else if (part.type === "data") {
    return checkData(out, part, at);
  } else {
    refuseField(out, at, `a ${part.type} part ${NO_BLOCK}`);
    return false;
  }

  refuseNamespaces(out, part, at);

  return true;
}

// The keys of a part's retained payload the kind carries back (PART_PAYLOADS); the others go by their path.
function ownPayloadOf(part: ContentPart): JsonObject | undefined {
  const payload = part.extensions?.[NAMESPACE];
  if (!isJsonObject(payload)) return undefined;

  const { keys } = PART_PAYLOADS[part.type];

  return Object.fromEntries(Object.entries(payload).filter(([key]) => keys.includes(key)));
}

// The first field of a part's retained payload out of the reader's shape, among the keys its kind carries back,
// or nothing where it fits or there is none.
function payloadFaultOf(part: ContentPart): string | undefined {
  const payload = part.extensions?.[NAMESPACE];
  if (payload === undefined) return undefined;

  return partRecordFault(ownPayloadOf(part) ?? payload);
}

// A key of the payload the part's kind never carries back goes by its path, as on a step or a call, the keys the
// reader wrote standing: a data part's block is written as given, so none of its payload comes back.
function refusePayloadKeys(out: Out, part: ContentPart, at: readonly FieldKey[]): void {
  const payload = part.extensions?.[NAMESPACE];
  if (!isJsonObject(payload)) return;

  const { keys } = PART_PAYLOADS[part.type];
  for (const key of Object.keys(payload)) {
    if (keys.includes(key)) continue;

    refuseField(
      out,
      [...at, "extensions", NAMESPACE, key],
      part.type === "data" ? BARE_BLOCK : NAMESPACE_KEY,
    );
  }
}

/**
 * What a part's own rules leave: what they named, whether it stands at all, and whether its retained payload is
 * the reader's shape, so the payload's rules (checkPartPayload) apply to it.
 */
interface PartStanding {
  readonly own: Out;
  readonly stands: boolean;
  readonly payload: boolean;
}

// A part by its block's rule (checkPartKind) and its retained payload's shape, the payload's own rules left to the
// caller, which may know the form the part renders in only once the drops are made.
function partStanding(
  part: ContentPart,
  at: readonly FieldKey[],
  context: PartContext,
): PartStanding {
  const own: Out = [];
  if (!checkPartKind(own, part, at, context)) return { own, stands: false, payload: false };

  // One judgment per holder: a payload out of shape goes whole, and no key of it is named beside.
  const fault = payloadFaultOf(part);
  if (fault !== undefined) {
    refuseField(
      own,
      [...at, "extensions", NAMESPACE],
      `the retained part payload is not the shape the reader wrote (${fault})`,
    );

    return { own, stands: true, payload: false };
  }

  refusePayloadKeys(own, part, at);

  return { own, stands: true, payload: true };
}

// Whether the part survives: false when it is refused whole, so a rule on what is left can tell, and nothing under
// it is named. `named` holds the calls the markers before this part named.
function checkPart(
  out: Out,
  part: ContentPart,
  at: readonly FieldKey[],
  context: PartContext,
): boolean {
  const { own, stands, payload } = partStanding(part, at, context);
  out.push(...own);
  if (payload) checkPartPayload(out, part, at, false);

  return stands;
}

// A part's extras against what its block gives back (PART_PAYLOADS): empty extras (which the reader never
// writes), extras a row rendering the text as a bare string drops whole (`asString`), and under the extras a field
// the writer builds from the part, each by its path.
function checkPartPayload(
  out: Out,
  part: ContentPart,
  at: readonly FieldKey[],
  asString = false,
): void {
  const { built } = PART_PAYLOADS[part.type];
  const payloadAt = [...at, "extensions", NAMESPACE];
  const extras = ownPayloadOf(part)?.extras;
  if (!isJsonObject(extras)) return;
  if (asString) {
    refuseField(out, [...payloadAt, "extras"], STRING_FRAGMENT);
    return;
  }
  if (Object.keys(extras).length === 0) {
    refuseField(out, [...payloadAt, "extras"], EMPTY_EXTRAS);
    return;
  }

  checkBuiltExtras(out, part, extras, [...payloadAt, "extras"], built);
}

// The extras fields the writer builds from the part: the kind's own (`built`), a text's type other than text, and
// a media source's type, media type, and data.
function checkBuiltExtras(
  out: Out,
  part: ContentPart,
  extras: JsonObject,
  at: readonly FieldKey[],
  built: readonly string[],
): void {
  // A text's extras without the block's type, or with another, go whole: what would be left lacks it too.
  if (part.type === "text" && extras.type !== "text") {
    refuseField(out, at, TEXT_EXTRAS_TYPE);
    return;
  }

  for (const key of built) {
    if (extras[key] !== undefined) refuseField(out, [...at, key], BUILT_KEY);
  }
  if (!(part.type === "image" || part.type === "document") || extras.source === undefined) return;

  const { source } = extras;
  if (!isJsonObject(source) || Object.keys(source).length === 0) {
    refuseField(out, [...at, "source"], SOURCE_EXTRAS);
    return;
  }

  for (const key of BUILT_KEYS.source) {
    if (source[key] !== undefined) refuseField(out, [...at, "source", key], BUILT_KEY);
  }
}

// A text's injected mark comes back only where the row carries one: a system step's row gives its parts its own
// kind (`carried`), any other row none, so a mark the row will not give back goes by its path.
function refuseUncarriedMarks(
  out: Out,
  parts: readonly ContentPart[],
  standing: readonly number[],
  list: readonly FieldKey[],
  carried: string | undefined,
): void {
  for (const index of standing) {
    const part = parts[index];
    if (part?.type !== "text" || payloadFaultOf(part) !== undefined) continue;

    const mark = injectedKindOf(part);
    if (mark !== undefined && mark !== carried) {
      refuseField(out, [...list, index, "extensions", NAMESPACE, "injected"], MARK_NOT_CARRIED);
    }
  }
}

// A result's content is blocks like a message's, less calls: a marker read out of a tool_result goes whole. The
// flag and the end ride on the result row, which a call without an output never writes, and the flag only when it
// says the call errored.
// A recorded result row sits past the row holding its call, or the writer's layout by line would put the answer
// before the question; the record goes whole and the result is written after every recorded row. A call the
// step's retained rows no longer hold (renamed) anchors no line while the rows around it keep theirs, so its
// result record goes the same way, and the session written reads; with no retained response at all the writer
// sits the response ahead of its results.
function resultLineFault(
  action: Action,
  result: RowRecord,
  response: RowRecord | undefined,
): string | undefined {
  if (response === undefined) return undefined;

  const call = response.entries.find((entry) => callIdOf(entry.row) === action.action_id);
  if (call === undefined) return RESULT_UNHELD;

  const line = result.entries[0]?.line;

  return line !== undefined && line <= call.line ? RESULT_LINE : undefined;
}

// The parts of a call's output that stand: a marker read out of a tool_result goes whole, the rest go by their
// block's rule. An output none of whose parts stands goes whole with the shared fold, leaving a call without one.
function standingOutput(out: Out, action: Action, at: readonly FieldKey[], blobs: Blobs): number {
  const output: readonly ContentPart[] = action.output ?? [];
  const standing: number[] = [];
  for (const [index, part] of output.entries()) {
    if (part.type === "action") {
      refuseField(out, [...at, "output", index], OUTPUT_MARKER);
    } else if (
      checkPart(out, part, [...at, "output", index], { actions: [], named: new Set(), blobs })
    ) {
      standing.push(index);
    }
  }
  refuseUncarriedMarks(out, output, standing, [...at, "output"], undefined);

  return standing.length;
}

// The call as the rows will hold it: as given while a part of its output stands, else without its output and the
// result fields that rode on it; its result row at the recorded line while the record stands.
function checkAction(
  out: Out,
  action: Action,
  at: readonly FieldKey[],
  walk: Walk,
  response: RowRecord | undefined,
): Call {
  refuseKeys(out, action, KEPT.action, at, NO_FIELD);
  refuseNamespaces(out, action, at);
  refuseNamespaceKeys(out, action, at, NAMESPACE_KEYS.record);
  if (action.arguments !== undefined && Object.keys(action.arguments).length === 0) {
    refuseField(out, [...at, "arguments"], EMPTY_ARGUMENTS);
  }
  // An output every part of which goes is folded away, the call then unanswered and its record never written: no
  // rule of a written row holds that record, which goes by its path rather than in silence; an output given empty
  // is an empty result row, written as any.
  const standing = standingOutput(out, action, at, walk.blobs);
  const answered = action.output !== undefined && (action.output.length === 0 || standing > 0);
  if (!answered) {
    for (const key of RESULT_FIELDS) {
      if (action[key] !== undefined) refuseField(out, [...at, key], UNANSWERED_RESULT);
    }
    if (verbatimExtension("action", action)?.record !== undefined) {
      refuseField(out, recordKeys(at), UNWRITTEN_RECORD);
    }
    const { output: _output, errored: _errored, end_time: _end, ...unanswered } = action;

    return { action: unanswered, line: Number.POSITIVE_INFINITY };
  }

  const trusted = retained(
    out,
    verbatimExtension("action", action)?.record,
    "result",
    at,
    walk,
    (result) => resultLineFault(action, result, response),
  );
  const record = claimed(out, trusted, at, walk);
  const lines = (record?.entries ?? []).map((entry) => entry.line);
  if (action.errored === false) refuseField(out, [...at, "errored"], FALSE_FLAG);

  return { action, line: lines.length === 0 ? Number.POSITIVE_INFINITY : Math.max(...lines) };
}

// The call a recorded response row holds, by the id of its one tool_use block.
function callIdOf(row: StoreRow): string | undefined {
  const message = isJsonObject(row.message) ? row.message : {};
  const [block] = Array.isArray(message.content) ? message.content : [];

  return isJsonObject(block) && block.type === "tool_use" && typeof block.id === "string"
    ? block.id
    : undefined;
}

// A model is written by its name: a record with nothing carried, or with no name (verbatim's namespace alone
// included), goes whole, else its keys outside the table.
function checkModel(out: Out, model: NonNullable<Step["model"]>, at: readonly FieldKey[]): void {
  if (allRefused(model, KEPT.model)) {
    refuseField(out, at, ALL_REFUSED);
  } else if (model.name === undefined) {
    refuseField(out, at, NAMELESS_MODEL);
  } else {
    refuseKeys(out, model, KEPT.model, at, NO_FIELD);
    refuseNamespaces(out, model, at);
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

  refuseKeys(out, metrics, KEPT.metrics, at, NO_FIELD);
  refuseNamespaces(out, metrics, at);
  for (const count of ZERO_COUNTS) {
    if (metrics[count] === 0) refuseField(out, [...at, count], ZERO_COUNT);
  }
  const { cache_read_tokens = 0, cache_write_tokens = 0 } = metrics;
  if (input >= cache_read_tokens + cache_write_tokens) return;

  for (const count of CACHE_COUNTS) {
    if ((metrics[count] ?? 0) > 0) refuseField(out, [...at, count], BELOW_CACHE);
  }
}

/** Whether a value at `at` stands as given: present, and one the shared encoding check did not name. */
function held<T>(value: T | undefined, at: readonly FieldKey[], faults: Faults): value is T {
  return value !== undefined && !faults.has(fieldPath(...at));
}

// The encoding faults among `keys` under `at`, spelled under the record as the shared fold spells a field under
// one refused whole.
function encodingReasons(
  at: readonly FieldKey[],
  keys: readonly string[],
  faults: Faults,
  prefix = "",
): string[] {
  return keys.flatMap((key) => {
    const why = faults.get(fieldPath(...at, key));

    return why === undefined ? [] : [`${prefix}${key}: ${why}`];
  });
}

// A recorded response row always writes its input and output tokens, so a recorded step whose metrics would
// carry neither has no row; a fresh step renders its usage from the exemplar.
function recordedUsageMissing(
  step: Step,
  record: RowRecord | undefined,
  at: readonly FieldKey[],
  faults: Faults,
): boolean {
  if (record === undefined) return false;

  const { metrics } = step;

  return (
    metrics === undefined ||
    allRefused(metrics, KEPT.metrics) ||
    !USAGE_COUNTS.every((count) => held(metrics[count], [...at, "metrics", count], faults))
  );
}

// Why a step has no row at all, before anything under it is looked at: a boundary short of what its row writes, or
// a recorded response without the usage its row writes; a count the encoding would change counts as short, its
// fault spelled under the step. Nothing when the step has a row.
function wholeStepRefusal(
  step: Step,
  record: RowRecord | undefined,
  at: readonly FieldKey[],
  faults: Faults,
): string[] {
  const { compaction } = step;
  const boundaryShort =
    step.source === "system" &&
    compaction !== undefined &&
    (compaction.trigger === undefined ||
      !BOUNDARY_COUNTS.every((count) =>
        held(compaction[count], [...at, "compaction", count], faults),
      ));
  if (boundaryShort) {
    return [
      BOUNDARY_FIELDS,
      ...encodingReasons([...at, "compaction"], BOUNDARY_COUNTS, faults, "compaction."),
    ];
  }
  if (step.source === "agent" && recordedUsageMissing(step, record, at, faults)) {
    return [
      RECORDED_USAGE,
      ...encodingReasons([...at, "metrics"], USAGE_COUNTS, faults, "metrics."),
    ];
  }

  return [];
}

// A boundary step holds neither content nor calls; another person's step holds no calls. Their markers go with
// them where the content is checked (checkContent), under no content refused whole.
function checkTurnCalls(out: Out, step: Step, at: readonly FieldKey[]): void {
  if (step.source === "system" && step.compaction !== undefined) {
    for (const key of ["content", "actions"] as const) {
      if (step[key] !== undefined) refuseField(out, [...at, key], BOUNDARY_ONLY);
    }
    return;
  }
  if (step.actions !== undefined) refuseField(out, [...at, "actions"], RESPONSE_ONLY);
}

// A person's or the harness's step: a response row alone holds a model, a stop reason, usage, and calls; its one
// row carries one time, the step's start; a compaction is the harness's boundary row, which a person's step never
// is, and the boundary row with its summary row hold the summary alone.
function checkTurnStep(out: Out, step: Step, at: readonly FieldKey[]): void {
  if (step.source === "user" && step.compaction !== undefined) {
    refuseField(out, [...at, "compaction"], NOT_HARNESS);
  }
  checkTurnCalls(out, step, at);
  for (const key of ["model", "stop_reason", "metrics"] as const) {
    if (step[key] !== undefined) refuseField(out, [...at, key], RESPONSE_ONLY);
  }
  if (step.end_time !== undefined) refuseField(out, [...at, "end_time"], ONE_TIME);
}

// The kind the harness injected the step's text as, as the writer will see it: off the text parts whose payload
// stands, since a payload out of the reader's shape goes in this pass with the kind it carried.
function injectedLeft(step: Step): string | undefined {
  const texts = (step.content ?? []).filter(
    (part) => part.type === "text" && payloadFaultOf(part) === undefined,
  );

  return injectedOf({ ...step, content: texts });
}

// The mark a step's row gives its text parts back where the row is no attachment (whose kind is the mark): a
// compact summary row its own, the meta row its own; a person's or the model's row none.
function carriedMark(step: Step): string | undefined {
  if (step.source !== "system") return undefined;

  return injectedLeft(step) === COMPACT_SUMMARY_KIND ? COMPACT_SUMMARY_KIND : META_KIND;
}

// The row a system step restores, decided as the writer decides it (turnRowOf): a compaction writes its boundary
// rows, and otherwise the attachment row it was read from, unless the text left is marked a compact summary or
// meta, which are user rows.
function attachmentRowOf(step: Step, record: RowRecord | undefined): StoreRow | undefined {
  if (step.source !== "system" || step.compaction !== undefined) return undefined;

  const mapped = turnRowOf(step, record?.entries[0], injectedLeft(step));

  return mapped.kind === "attachment" ? mapped.entry.row : undefined;
}

// A person's or the harness's record restores its row where the row is of the kind the step maps to (turnRowOf);
// of another kind (a user step over an attachment row, the harness's text marked meta over one, a meta row marked
// a summary) the writer would restore neither it nor the rows before it, so the record goes whole and the step
// writes fresh. A person's compaction goes by its path in the same pass, so the row is judged beside it. The
// shape held the record to its one entry.
function rowReplaced(step: Step, record: RowRecord): string | undefined {
  const held = recordKindOf(step);
  if (held === "response" || held === "compaction") return undefined;

  const entry = record.entries[0] as RowEntry;
  const mapped = turnRowOf(step, entry, injectedLeft(step)).kind;
  const kind = rowKindOf(entry.row);
  if (kind === mapped) return undefined;

  return `the step maps to a ${mapped} row, not the ${kind ?? entry.row.type} row retained, which the writer would not restore; the record goes with the rows before it, and the step writes fresh`;
}

/** A part's standing by its block's rule, at its index in the content. */
type StandingPart = JudgedPart & { readonly payload: boolean };

// A survivor's payload by the slot it fills, once the step's own drops are made: a bare string's text carries no
// extras (STRING_FRAGMENT), and a block's text goes whole where its extras would not stand, since the block it
// writes reads back with its type in them.
function slotted(
  judged: StandingPart,
  part: ContentPart,
  partAt: readonly FieldKey[],
  slot: FragmentSlot | undefined,
  walk: Walk,
): StandingPart {
  if (judged.payload) checkPartPayload(judged.own, part, partAt, slot?.form === "string");
  if (
    slot?.form === "block" &&
    part.type === "text" &&
    !extrasStand(part, partAt, goneOf(judged.own, walk))
  ) {
    refuseWhole(judged.own, partAt, BLOCK_TEXT_EXTRAS);

    return { ...judged, stands: false };
  }

  return judged;
}

// Each part by its block's rule, then the survivors by the slots they fill where they fill the layout at all:
// `filled` says whether the ones left after the slots' own rules, which may take a text, still do.
function judgedBySlot(
  step: Step,
  fragments: readonly RenderedFragment[],
  contentAt: readonly FieldKey[],
  walk: Walk,
): { readonly judged: StandingPart[]; readonly filled: boolean } {
  const parts = step.content ?? [];
  const judged: StandingPart[] = parts.map((part, index) => ({
    index,
    ...turnPartStanding(step, part, [...contentAt, index], walk.blobs),
  }));
  const first = judged.filter(({ stands }) => stands);
  const fits = fitsFragments(
    fragments,
    first.map(({ index }) => parts[index] as ContentPart),
  );
  if (!fits) return { judged, filled: false };

  const slots = fragmentSlots(fragments);
  const bySlot = new Map(
    first.map(
      (entry, slot) =>
        [
          entry.index,
          slotted(
            entry,
            parts[entry.index] as ContentPart,
            [...contentAt, entry.index],
            slots[slot],
            walk,
          ),
        ] as const,
    ),
  );

  const final = judged.map((entry) => bySlot.get(entry.index) ?? entry);

  return { judged: final, filled: final.filter(({ stands }) => stands).length === first.length };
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

// The parts of a step that is no response, checked as its row holds them, and the ones that survive: a boundary
// row holds none (its content went whole with its calls), an attachment row's fill its fragments
// (checkAttachmentContent), a person's row every part with the markers of its calls going as the calls do. An
// empty content is a list the row cannot tell from none, and a person's row opening with a result block is read as
// a result.
function checkTurnContent(
  out: Out,
  step: Step,
  at: readonly FieldKey[],
  walk: Walk,
  record: RowRecord | undefined,
): void {
  const parts = step.content ?? [];
  if (step.source === "system" && step.compaction !== undefined) return;

  const attachment = attachmentRowOf(step, record);
  if (attachment !== undefined) {
    checkAttachmentContent(out, step, attachment, at, walk);
    return;
  }
  if (step.content !== undefined && parts.length === 0) {
    refuseField(out, [...at, "content"], EMPTY_LIST);
    return;
  }

  const { judged, openers } = judgedParts(step, [...parts.keys()], at, walk.blobs, true);
  const standing = judged.filter(({ index, stands }) => stands && !openers.includes(index));
  refuseUncarriedMarks(
    out,
    parts,
    standing.map(({ index }) => index),
    [...at, "content"],
    carriedMark(step),
  );
  for (const { index, own } of judged) {
    if (openers.includes(index)) {
      refuseField(out, [...at, "content", index], RESULT_ROW_OPENING);
    } else {
      out.push(...own);
    }
  }
}

/** A turn's part by its row's rule: what the walk named on it, and whether it stands. */
interface JudgedPart {
  readonly index: number;
  readonly own: Out;
  readonly stands: boolean;
}

// The parts of a turn at `checked`, each judged (turnPart), and among the ones standing the result blocks at the
// head (`opening` where the row is a person's), which open result rows and go whole in turn.
function judgedParts(
  step: Step,
  checked: readonly number[],
  at: readonly FieldKey[],
  blobs: Blobs,
  opening: boolean,
): { readonly judged: JudgedPart[]; readonly openers: number[] } {
  const parts = step.content ?? [];
  const judged = checked.map((index) => ({
    index,
    ...turnPart(step, parts[index] as ContentPart, [...at, "content", index], blobs),
  }));
  const standing = judged.filter(({ stands }) => stands).map(({ index }) => index);

  return { judged, openers: opening ? openingResults(parts, standing) : [] };
}

// A part of a turn by its row's rule, with what the walk names on it held apart, since a part refused whole
// afterwards takes that with it: a marker goes whole where the step's calls go. The payload's rules wait on the
// caller, which knows the form the part renders in.
function turnPartStanding(
  step: Step,
  part: ContentPart,
  partAt: readonly FieldKey[],
  blobs: Blobs,
): PartStanding {
  if (step.actions !== undefined && part.type === "action") {
    const own: Out = [];
    refuseField(own, partAt, RESPONSE_ONLY);

    return { own, stands: false, payload: false };
  }

  return partStanding(part, partAt, { actions: step.actions ?? [], named: new Set(), blobs });
}

// A part of a turn whose row renders blocks, its payload judged as such.
function turnPart(
  step: Step,
  part: ContentPart,
  partAt: readonly FieldKey[],
  blobs: Blobs,
): { readonly own: Out; readonly stands: boolean } {
  const standing = turnPartStanding(step, part, partAt, blobs);
  if (standing.payload) checkPartPayload(standing.own, part, partAt, false);

  return { own: standing.own, stands: standing.stands };
}

// The result blocks at the head of a person's content, among the parts the drops leave: each opens a result row,
// so each goes whole in turn.
function openingResults(parts: readonly ContentPart[], standing: readonly number[]): number[] {
  const openers: number[] = [];
  for (const index of standing) {
    const part = parts[index];
    if (part?.type !== "data" || part.data.type !== RESULT_BLOCK) break;

    openers.push(index);
  }

  return openers;
}

// Whether the record's rows would be restored in place: as many as the step's blocks, with the same identities in
// the same order, as the writer decides it.
function restoredInPlace(parts: readonly ContentPart[], record: RowRecord | undefined): boolean {
  if (record === undefined) return false;

  const live = blockIdentities(identityBlocksOf(parts));
  const ordered = [...record.entries].sort(
    (a, b) => Number(a.row.apiBlockIndex ?? 0) - Number(b.row.apiBlockIndex ?? 0),
  );
  const recorded = blockIdentities(
    ordered.map((entry) => {
      const message = isJsonObject(entry.row.message) ? entry.row.message : {};
      const [block] = Array.isArray(message.content) ? (message.content as Block[]) : [];

      return block ?? { type: "" };
    }),
  );

  return live.length === recorded.length && live.every((identity, at) => identity === recorded[at]);
}

// The end a response reads back with (EndSource): its start, when its one row is all there is; the time of the
// result that stands last in the file, when a result row does; its own, when a response row stands last after
// every result, which carries the step's end as given.
function endReadBack(step: Step, left: Surviving, record: RowRecord | undefined): EndSource {
  const answered = left.calls.filter(({ action }) => action.output !== undefined);
  if (answered.length === 0) {
    return left.parts.length > 1 ? { carried: true } : { carried: false, time: step.start_time };
  }

  let last = step.start_time;
  const results = answered.map(({ action, line }, sequence) => {
    last = action.end_time ?? last;

    return { line, sequence, time: last };
  });
  const responseLast = restoredInPlace(left.parts, record)
    ? Math.max(...(record as RowRecord).entries.map((entry) => entry.line))
    : Number.NEGATIVE_INFINITY;
  if (responseLast > Math.max(...results.map((result) => result.line))) return { carried: true };

  const standing = results.toSorted((a, b) => a.line - b.line || a.sequence - b.sequence).at(-1);

  return { carried: false, time: standing?.time };
}

// A response's end stands only where a row of its own carries it; elsewhere it reads back as another time (one
// unknown here, where neither the step nor its call names a time, is the chain's), and an end given otherwise is
// refused by its path.
function checkEnd(
  out: Out,
  step: Step,
  at: readonly FieldKey[],
  left: Surviving,
  record: RowRecord | undefined,
): void {
  if (step.end_time === undefined) return;

  const answered = left.calls.some(({ action }) => action.output !== undefined);
  if (answered) {
    const end = endReadBack(step, left, record);
    if (!end.carried && end.time !== step.end_time) {
      refuseField(out, [...at, "end_time"], RESULT_END);
    }
    return;
  }
  if (left.parts.length <= 1 && step.end_time !== step.start_time) {
    refuseField(out, [...at, "end_time"], ONE_ROW_END);
  }
}

// The calls the markers name, in marker order, against the list as given: equal, the list stands; else the calls
// go with their markers, since the reader gives them back in block order.
function markersInOrder(
  parts: readonly ContentPart[],
  markers: readonly number[],
  actions: readonly Action[],
): boolean {
  const named = new Set(markers.map((index) => (parts[index] as { action_id: string }).action_id));
  const listed = actions.filter((action) => named.has(action.action_id));

  return isDeepStrictEqual(
    listed.map((action) => action.action_id),
    markers.map((index) => (parts[index] as { action_id: string }).action_id),
  );
}

// The parts of a response that survive their own rules, and the calls the surviving markers name.
function survivingParts(
  out: Out,
  step: Step,
  at: readonly FieldKey[],
  blobs: Blobs,
): { readonly survivors: number[]; readonly named: Set<string> } {
  const parts = step.content ?? [];
  const named = new Set<string>();
  const survivors: number[] = [];
  for (const [index, part] of parts.entries()) {
    if (
      checkPart(out, part, [...at, "content", index], { actions: step.actions ?? [], named, blobs })
    ) {
      survivors.push(index);
      if (part.type === "action") named.add(part.action_id);
    }
  }

  return { survivors, named };
}

// A call no surviving marker names goes whole; the list goes whole when none is named, since dropping each
// would leave an empty list.
function refuseUnnamed(
  out: Out,
  actions: readonly Action[],
  named: ReadonlySet<string>,
  at: readonly FieldKey[],
): void {
  const unnamed = actions.flatMap((action, index) => (named.has(action.action_id) ? [] : [index]));
  if (actions.length > 0 && unnamed.length === actions.length) {
    refuseField(out, [...at, "actions"], NO_NAMED_ACTION);
    return;
  }
  for (const index of unnamed) refuseField(out, [...at, "actions", index], UNNAMED_ACTION);
}

// A response's parts and calls as the rows will hold them: every part by its block's rule, each call named by one
// marker and listed in the markers' order, a call no marker names whole, and an empty list of calls as none.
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

  const { survivors, named } = survivingParts(own, step, at, walk.blobs);
  refuseUncarriedMarks(own, parts, survivors, [...at, "content"], undefined);
  const markers = survivors.filter((index) => parts[index]?.type === "action");
  if (!markersInOrder(parts, markers, actions)) {
    // The calls go whole with their markers, so nothing named under either stands.
    const whole = [[...at, "actions"], ...markers.map((index) => [...at, "content", index])];
    out.push(...own.filter((field) => !whole.some((keys) => underPath(field.path, keys))));
    if (step.actions !== undefined) refuseField(out, [...at, "actions"], ACTION_ORDER);
    for (const index of markers) refuseField(out, [...at, "content", index], ACTION_ORDER);

    return {
      parts: survivors
        .filter((index) => !markers.includes(index))
        .map((index) => parts[index] as ContentPart),
      calls: [],
    };
  }

  out.push(...own);
  refuseUnnamed(out, actions, named, at);
  const calls: Call[] = [];
  for (const [index, action] of actions.entries()) {
    if (!named.has(action.action_id)) continue;

    calls.push(checkAction(out, action, [...at, "actions", index], walk, record));
  }

  return { parts: survivors.map((index) => parts[index] as ContentPart), calls };
}

// A response's own fields have their rules; another step's kind refuses them whole, so no leaf is named under
// them, and only the boundary row's compaction has its keys looked at. A person's calls go whole (checkTurnStep)
// and their markers with them (checkTurnContent), so nothing under them is named again.
function checkStep(out: Out, step: Step, at: readonly FieldKey[], walk: Walk): void {
  const own: Out = [];
  const { faults } = walk;
  const trusted = retained(
    own,
    verbatimExtension("step", step)?.record,
    recordKindOf(step),
    at,
    walk,
    (held) => rowReplaced(step, held),
  );
  const record = claimed(own, withoutUnwrittenSummary(own, step, trusted, at), at, walk);
  const whole = wholeStepRefusal(step, record, at, faults);
  if (whole.length > 0) {
    for (const why of whole) refuseField(out, at, why);
    return;
  }

  refuseKeys(own, step, KEPT.step, at, NO_FIELD);
  refuseNamespaces(own, step, at);
  refuseNamespaceKeys(own, step, at, NAMESPACE_KEYS.record);
  if (step.source !== "agent") {
    checkTurnStep(own, step, at);
    if (step.compaction !== undefined && step.source === "system") {
      refuseKeys(own, step.compaction, KEPT.compaction, [...at, "compaction"], NO_FIELD);
      refuseNamespaces(own, step.compaction, [...at, "compaction"]);
    }
    checkTurnContent(own, step, at, walk, record);
    out.push(...own);
    return;
  }

  if (step.compaction !== undefined) refuseField(own, [...at, "compaction"], NOT_HARNESS);
  if (step.model !== undefined) checkModel(own, step.model, [...at, "model"]);
  if (step.metrics !== undefined) checkMetrics(own, step.metrics, [...at, "metrics"], faults);
  const left = checkResponseContent(own, step, at, walk, record);
  if (left.parts.length + left.calls.length === 0) {
    refuseField(out, at, NO_BLOCK_LEFT);
    return;
  }

  checkEnd(own, step, at, left, record);
  out.push(...own);
}

// Every side row the trajectory's records carry, in the order the writer emits them: within a step its entries
// by file line, a result's entry only while its action still carries an output (an unanswered action's rows are
// never written), each entry's rows before it; then the rows that trailed the file.
function sideRowsOf(trajectory: TrajectoryWithSteps): StoreRow[] {
  const rows: StoreRow[] = [];
  for (const step of trajectory.steps) {
    const answered = (step.actions ?? []).filter((action) => action.output !== undefined);
    const entries = [
      ...(recordOf(step)?.entries ?? []),
      ...answered.flatMap((action) => recordOfAction(action)?.entries ?? []),
    ].toSorted((a, b) => a.line - b.line);
    for (const entry of entries) rows.push(...entry.before);
  }
  rows.push(...(recordOfTrajectory(trajectory.trajectory)?.after ?? []));

  return rows;
}

function checkEnvironment(
  out: Out,
  given: EnvironmentDefinition,
  derived: EnvironmentDefinition | undefined,
  at: readonly FieldKey[],
): void {
  refuseKeys(out, given, KEPT.environment, at, NO_FIELD);
  refuseNamespaces(out, given, at);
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
): void {
  const { agent, environments, start_time } = trajectory.trajectory;
  const shape = sideRowsOf(trajectory).findLast((row) => row.type === SHAPE_ROW) as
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
  refuseKeys(out, agent, KEPT.agent, at, NO_FIELD);
  refuseNamespaces(out, agent, at);
  if (agent.model !== undefined) checkModel(out, agent.model, [...at, "model"]);
}

// The entries of a container by key, none for a scalar.
function entriesOf(value: unknown): (readonly [FieldKey, unknown])[] | undefined {
  if (Array.isArray(value)) return value.map((item, index) => [index, item] as const);
  if (isJsonObject(value)) return Object.entries(value);

  return undefined;
}

/** Whether the drops of this pass take the value at `keys`: a leaf the encoding names, or anything under a path a rule named. */
type Gone = (keys: readonly FieldKey[]) => boolean;

// Whether a value at `keys` survives the drops as the writer sees it: not taken itself, and an empty container or
// one with a surviving entry, since the fold takes only a container every entry of which goes.
function survives(value: unknown, keys: readonly FieldKey[], gone: Gone): boolean {
  if (gone(keys)) return false;

  const entries = entriesOf(value);
  if (entries === undefined) return true;

  return (
    entries.length === 0 || entries.some(([key, item]) => survives(item, [...keys, key], gone))
  );
}

// Whether a part's extras are there for the writer, which then gives blocks: present, and not emptied by the drops.
function extrasStand(part: ContentPart, partAt: readonly FieldKey[], gone: Gone): boolean {
  const extras = (part.extensions?.[NAMESPACE] as { extras?: unknown } | undefined)?.extras;

  return (
    extras !== undefined && survives(extras, [...partAt, "extensions", NAMESPACE, "extras"], gone)
  );
}

// What this pass takes off a part: the leaves the encoding names, and whatever the part's own judgment named.
function goneOf(own: readonly UnsupportedField[], walk: Walk): Gone {
  const roots = own.map((field) => fieldKeys(field.path));

  return (keys) => {
    const path = fieldPath(...keys);

    return walk.faults.has(path) || roots.some((root) => underPath(path, root));
  };
}

// Whether the writer gives the step's content as a bare string, the one form the reader folds as a summary: of the
// parts the turn rules, the encoding check, and the fold leave, one text part without extras and nothing else.
function writtenAsString(step: Step, at: readonly FieldKey[], walk: Walk): boolean {
  const parts = step.content ?? [];
  const { judged, openers } = judgedParts(step, [...parts.keys()], at, walk.blobs, true);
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

// The harness the namespace names on a header is the reader's own, name and version both: a value naming them
// with a key beside goes by that key, any other value whole, since the reader gives its own back either way.
function checkHarness(out: Out, header: Trajectory, at: readonly FieldKey[]): void {
  const harness = (header.extensions?.[NAMESPACE] as { harness?: unknown } | undefined)?.harness;
  if (harness === undefined) return;

  const harnessAt = [...at, "extensions", NAMESPACE, "harness"];
  const named =
    isJsonObject(harness) && harness.name === READER.name && harness.version === READER.version;
  if (!named) {
    refuseField(out, harnessAt, HARNESS_VALUE);
    return;
  }

  refuseKeys(out, harness, Object.keys(READER), harnessAt, HARNESS_KEY);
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
  refuseKeys(own, header, kept, at, NO_FIELD);
  refuseNamespaces(own, header, at);
  refuseNamespaceKeys(own, header, at, NAMESPACE_KEYS.trajectory);
  checkHarness(own, header, at);
  const record = retainedOfTrajectory(own, header, at, sidechain, walk.faults);
  if (!sidechain && record?.meta !== undefined) {
    refuseField(own, [...recordKeys(at), "meta"], MAIN_META);
  }
  if (
    sidechain &&
    record === undefined &&
    sidechainDestination(trajectory, undefined) === undefined
  ) {
    refuseField(out, at, NO_DESTINATION);
    return;
  }

  // A reason the sidechain does not name is the reader's to give; another reason has no place.
  const reason = header.parent_reason;
  if (sidechain && reason !== undefined && reason !== SUBAGENT_REASON) {
    refuseField(own, [...at, "parent_reason"], SIDECHAIN_REASON);
  }
  checkAgent(own, header.agent, [...at, "agent"]);
  const stepsGone = new Set<string>();
  let open: Step | undefined;
  for (const [index, step] of trajectory.steps.entries()) {
    const stepAt = [...at, "steps", index];
    const before = own.length;
    if (foldedSummary(step, open, stepAt, walk)) {
      refuseField(own, stepAt, SUMMARY_FOLDED);
    } else {
      checkStep(own, step, stepAt, walk);
    }

    const gone = own.slice(before).some((field) => field.path === fieldPath(...stepAt));
    walk.uuids.settle(!gone);
    if (gone) {
      stepsGone.add(fieldPath(...stepAt));
    } else if (stopsSummaryWalk(step)) {
      open = step;
    }
  }
  if (sidechain && stepsGone.size === trajectory.steps.length) {
    refuseField(out, at, NO_STEP);
    return;
  }

  out.push(...own);
}

// The meta file is written from the sidechain's parent action, which the reader takes back from the file, so a
// retained meta naming another call cannot be restored as read: it goes whole, and the writer names the link's.
function checkMetaLink(
  out: Out,
  trajectory: TrajectoryWithSteps,
  at: readonly FieldKey[],
  held: number | undefined,
  gone: Refused["gone"],
): void {
  const recordAt = recordKeys(at);
  const record = gone(recordAt) ? undefined : recordOfTrajectory(trajectory.trajectory);
  if (record?.meta === undefined) return;
  if (held === undefined) {
    refuseField(out, [...recordAt, "meta"], META_UNLINKED);
    return;
  }

  if (record.meta.toolUseId !== trajectory.trajectory.parent_action_id) {
    refuseField(out, [...recordAt, "meta"], META_LINK);
  }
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
  holders: ReadonlyMap<string, number>,
  gone: Refused["gone"],
): void {
  for (const [index, trajectory] of document.trajectories.entries()) {
    const at = trajectoryKeys(document, index);
    if (!isSidechainOf(main, trajectory) || gone(at)) continue;

    const { parent_action_id, parent_step_id } = trajectory.trajectory;
    const held = parent_action_id === undefined ? undefined : holders.get(parent_action_id);
    if (parent_action_id !== undefined && held === undefined) {
      refuseField(out, [...at, "parent_action_id"], NO_SUCH_CALL);
    }
    checkMetaLink(out, trajectory, at, held, gone);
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

// What is judged on the document the drops leave, the shared fold applied (an output every part of which went is
// no output): a sidechain's links against the calls the session still makes, and the header fields a row answers
// for against the shape row, the environment attachment, the last response, and the first step still there.
function checkOnWhatIsLeft(
  out: Out,
  document: AtifTrajectory,
  main: TrajectoryWithSteps,
  workspace: string,
): void {
  const { gone, recordGone } = refusedOf(out);
  const left = withoutFields(
    document,
    foldEmptied(document, out).map((field) => field.path),
  );
  // The drops keep the surviving trajectories in order, so the k-th survivor here is the k-th record left there.
  const survivors = document.trajectories.flatMap((trajectory, index) =>
    recordGone(index, trajectoryKeys(document, index)) ? [] : [{ trajectory, index }],
  );
  const leftMain = left.trajectories[survivors.findIndex(({ trajectory }) => trajectory === main)];
  const holders = new Map<string, number>();
  for (const [index, step] of (leftMain?.steps ?? []).entries()) {
    for (const action of step.actions ?? []) holders.set(action.action_id, index + 1);
  }
  checkLinks(out, document, main, holders, gone);
  for (const [position, { trajectory, index }] of survivors.entries()) {
    const entry = left.trajectories[position];
    if (entry === undefined || (trajectory !== main && !isSidechainOf(main, trajectory))) continue;

    checkDerivedHeader(out, entry, trajectoryKeys(document, index), workspace);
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
  const mainAt = trajectoryKeys(document, document.trajectories.indexOf(main));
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
 * @throws {UnwritableDocumentError} a response left with no model to write, its own or its trajectory's, or a
 *   session left with no step
 */
export function unsupportedFields(
  document: AtifTrajectory,
  workspace: string,
  blobs: Blobs,
): UnsupportedField[] {
  const out: Out = [];
  const main = rootTrajectory(document);
  const faults = encodingFaultsOf(document);
  for (const [index, trajectory] of document.trajectories.entries()) {
    const at = trajectoryKeys(document, index);
    const walk: Walk = {
      blobs,
      faults,
      uuids: new FileUuids(),
      agentId: trajectory === main ? undefined : trajectory.trajectory_id,
    };
    if (trajectory === main) {
      checkTrajectory(out, trajectory, at, false, walk);
    } else if (trajectory.trajectory.parent_trajectory_id === main.trajectory_id) {
      checkTrajectory(out, trajectory, at, true, walk);
    } else {
      refuseField(out, at, NOT_SIDECHAIN);
    }
  }
  refuseDocumentRecords(out, document);
  checkIdentities(out, document, main);
  checkOnWhatIsLeft(out, document, main, workspace);
  refuseUnwrittenNamespace(out, document, writesNamespace);
  refuseEncoding(out, document, LIMITS);
  refuseDerived(out, document);
  requireModels(out, document, main);

  return out;
}
