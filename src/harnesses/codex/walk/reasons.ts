// The words and the tables of the codex walk: the reason each rule gives (in the words the refusal carries), the
// keys each line kind keeps, and the types the rules share. A leaf of the walk, so the step rules (steps.ts)
// and the admission (walk.ts) read one declaration.

import type { Blobs } from "../../../atif/document/blobs.ts";
import type { Step } from "../../../atif/document/records.ts";
import { DERIVED_HEADER, OWN_HEADER, type UnsupportedField } from "../../contract/walk/walk.ts";
import type { AdmittedAction, ItemPart } from "../store/plan.ts";
import type { KeptNameFate } from "../store/util.ts";

// The reason each rule gives, in the words the refusal carries.
export const NO_FIELD = "no rollout line has a field for it";
export const EMPTY_ENVIRONMENTS =
  "an empty list no rollout spells; the reader gives the thread's one environment, the cwd it resumes under";
export const ONE_ENVIRONMENT =
  "the rollout records one environment, the thread's: the cwd it resumes under";
export const CWD_FROM_TARGET =
  "the thread's cwd is the workspace the rollout is written for (the directory `to` is given, else this field's); written for another, it would read back as that one";
export const CWD_ABSOLUTIZED = (word: string): string =>
  `the cwd reads back as the deserialize absolutizes it, ${word}; the rollout carries that spelling`;
export const SHELL_FROM_WORLD =
  "the shell the stored world state names is the block Codex last sent, which the writer carries as that line, not as a field of the thread";
export const RESPONSE_ONLY =
  "the usage record is the only line that holds it, and only a response writes one";
export const STOP_ON_RESPONSE =
  "a response's last item alone carries a status; a person's or the harness's step writes no response";
export const NO_LAST_STATUS =
  "the last item the step writes carries no status (a reasoning item), so the stop reason would not come back";
export const END_EVENT_ONLY =
  "the last turn's end event alone carries the run's error, and the kept event lines give back none, or another";
export const CALL_ONLY = "only a response holds a call item";
export const COMPACTED_ONLY =
  "a compacted line holds the summary and the replacement history alone";
export const NOT_HARNESS =
  "a compacted line is the harness's own step, never a person's or the model's";
export const MODEL_NAME_ONLY = "a usage record names a model, nothing more about it";
export const AGENT_MODEL_ONLY =
  "the turn contexts name the model and session_meta its provider, nothing more";
export const ONE_THREAD = "a rollout is one thread; the root trajectory is it";
export const NO_ITEM = "has no Codex item";
export const NO_OUTPUT_FORM = "a tool output holds text and images alone";
export const NO_ACTION = "names no action of its step";
export const NO_FAILURE_MARK =
  "the rollout marks no failed call; the reader derives the flag from a one-text output's non-zero exit line";
export const FAILED_BY_OUTPUT = "the output's exit line says the call failed";
export const FALSE_FLAG =
  "the rollout marks no unfailed call either; the reader gives the flag only where the output's exit line says the call failed, so a false one reads back as none";
export const ZERO_COUNT =
  "the usage object's zero is ATIF's absence; name no count or a positive one";
export const NOT_SUMMARIZED =
  "a reasoning item spells a summary by its summary list alone; false is its absence";
export const EMPTY_REASONING =
  "a reasoning item spells its text by its summary and content lists, and this part names none; an empty text would stand in";
export const URI_IMAGE = "an input_image by URL carries the URL alone, with no size";
export const TYPED_URI_IMAGE =
  "an input_image by URL carries the URL alone and reads back as image/*; a typed one has no place";
export const BLOB_IMAGE =
  "an image by digest carries its bytes; a URL beside the digest has no field";
export const BLOB_IMAGE_SIZE = "an image by digest reads back with its blob's own size";
export const NO_BLOB =
  "an image by digest carries its blob, and the document holds no bytes under this one";
export const MEDIA_TYPE_FORM =
  "an image by digest is written as a data URL under its media type, which reads back as type/subtype alone; this one would not come back as given";
export const REPEATED_MARKER =
  "a second marker naming one call; the item would carry the call twice";
export const REPEATED_ITEM =
  "a second holder naming one kept item; the file would carry the item twice under its id";
export const DATA_IMAGE_TYPE =
  "an input_image by data URL reads back with the URL's own media type; another type has no place";
export const DATA_IMAGE_SIZE = "an input_image by data URL reads back with its bytes' own size";
export const CUSTOM_INPUT = "a custom tool call carries its input text alone";
export const NO_CUSTOM_INPUT =
  "a custom tool call's input is one string, and this call has none; the item would carry an empty one in its place";
export const FIXED_CALL_NAME =
  "a local shell call or a web search call names no tool; the reader names the action after the item's kind, and another name has no field";
export const NO_EXEC_ACTION =
  "a local shell call's arguments are its exec action as Codex's LocalShellExecAction reads it, and this call's are not, so the item cannot stand";
export const WEB_SEARCH_ACTION =
  "a web search's arguments are its action as Codex's WebSearchAction reads it, and these are not, so the item would carry none";
export const ACTION_KEYS_ONLY =
  "a local shell call's or a web search's arguments are the keys its action declares, which alone the reader reads back; this key has no place among them";
export const WEB_SEARCH_OUTPUT =
  "a web search call has no output item; its result reaches the model inside the response, so an output has no line";
export const OUTPUT_KIND =
  "the retained output item is of another pairing than the call's, or under another call id (Codex pairs a call with its output by kind and call id, PairKey in normalize.rs), so it would read back as an output no call made";
export const SEARCH_OUTPUT_UNPAIRED =
  "the retained record holds a tool search output the harness ran whose call id names no tool search call before it on the step, which the reader refuses as an output no open response made";
export const NO_CALL_ID_OUTPUT =
  "Codex pairs a local shell call with its output by call_id alone (normalize.rs), and this call was written with none, so an output would be an orphan Codex drops";
export const CALL_GONE = "names a call that goes whole";
export const RESPONSE_REASONING =
  "a reasoning item belongs to a response; on another step it would read back as one";
export const ALL_REFUSED = "none of its keys has a field, so the record goes whole";
export const ZERO_ONLY =
  "every count it has is a zero the usage object spells as absence, so the record goes whole";
export const TELLS_APART =
  "the store tells two responses apart by the usage record or the output between them, and this one has neither before the response after it; keep its metrics or merge the steps";
export const MIRROR =
  "the base developer step is the source of the base instructions, and this mirror differs from it";
export const NO_TURN_LINE =
  "the turn contexts carry the trajectory's model, and this document writes none: no step opens a turn, and no kept turn context keeps an item";
export const EMPTY_PROVIDER =
  "codex fills an empty provider with its default, so an empty one would not read back";
export const UNNAMEABLE_START =
  "the rollout file is named by the start's UTC day and clock with a four-digit year, which this text names none of";
export const UNRESUMABLE_START =
  "Codex reads a thread's start back in milliseconds and takes a count before 2020 as seconds (epoch_millis_to_datetime in its state crate), so a start before 1969-09-26T12:49:58.772Z falls outside its calendar on resume and the thread fails to read";

// Why a retained rollout name goes by its path, by the fate the store gives it (keptNameFate in store/util.ts).
export const KEPT_NAME_REASONS: Readonly<Record<Exclude<KeptNameFate["kind"], "kept">, string>> = {
  "off-grammar":
    "the writer keeps a rollout file name of Codex's grammar, rollout-<stamp>-<thread id>.jsonl or a reverted thread's rollout-<stamp>-<thread id>_<rollout id>.jsonl, which Codex lists a thread by; this retained name is of neither form",
  "unlistable-stamp":
    "Codex parses a rollout file's stamp as a calendar time and lists no file named otherwise; this retained name's stamp is no calendar time (a 60th second, an impossible day, an hour past 23)",
  "other-thread":
    "Codex finds a thread's rollout by the thread id in its file name, and this retained name names neither this thread nor the one the rollout was recorded under",
  compressed:
    "this retained name is a compressed rollout's (.jsonl.zst), which the writer never writes and the reader does not read",
};

export const NAME_NOT_UNIQUE =
  "Codex finds a lineage's files by the rollout id in each name, and this retained name carries the rollout id of a file before it, so the written header would name the file as its own base";

export const NAME_NOT_NEWEST =
  "Codex resumes a thread at its newest rollout by the name's stamp, then the rollout id, and this retained name does not sort after the name of the file its history continues from; the writer names the file afresh by its header's time";

export const COUNTS_MISSING =
  "the usage record writes an input and an output count; this record lacks one, or spells one as a negative zero, and a zero would stand in";
export const EMPTY_LIST = "an empty list reads back as none; the rollout cannot tell them apart";
export const NOTHING_LEFT =
  "nothing of it would come back, and the empty list left reads back as none";
export const EMPTY_ARGUMENTS =
  "an empty arguments object reads back as none; the call item's text cannot tell them apart";
export const NO_SUMMARY =
  "a compacted line holds its summary message, and this compaction names none; an empty one would stand in";
export const MARKER_ORDER =
  "the reader places the calls in their markers' order, a call no part names after them; this call and its marker sit out of the calls' order";
export const SOURCE_BY_TEXT =
  "the rollout tells the harness's message from a person's by the role and the text's opening alone, and this step would read back as the other's";
export const END_WITHOUT_OUTPUT =
  "an output line carries a call's end, and this call has no output";
export const START_ON_LINE =
  "a step's start is its first line's time, and this step's first line carries its call's start";
export const END_ON_LINE =
  "a step's end is its last line's time, and this step's last line carries another time: its one line the start, an output its call's end, a call its start";
export const MISMARKED =
  "the reader marks a part by its text alone, on the harness's or the person's message on a line retaining no source: the base part by the base text the file carries, a block by its opening; this mark would not come back, and the part stands without it";
export const OUTPUT_RECORD_UNWRITTEN =
  "an output line carries the retained output item, and this call writes none";
export const CALL_INDEX =
  "the item index names no kept call item; the writer would render the call anew";
export const BASE_FROM_TRAJECTORY =
  "the base instructions are the trajectory's; with none in it, the writer drops the kept record's";
export const META_PROVIDER =
  "the provider is the agent's model's; with none there, the writer drops the kept record's";
export const REMOVED_TURN =
  "the plan removes the turn context no item follows (an empty turn), the line and every key of it";
export const USAGE_BEFORE_TURN =
  "no turn context precedes the usage line in the plan, so no turn carries the record's ids, which the writer settles from the turn active at its place";
export const SURPLUS_METADATA =
  "a history metadata entry past the history's items; Codex holds the two lists to one length, and the writer settles one entry per item";
export const USAGE_RECORD_UNWRITTEN =
  "a usage line carries the retained usage record, and this response writes none";
export const BASE_BY_TEXT =
  "the reader marks a text that is the base instructions as the base part; this part carries no such mark, and would read back as it";
export const DUPLICATE_ITEM_ID =
  "an item id another kept item of the document carries; the rollout indexes its items by id";
export const DUPLICATE_RESPONSE_ID =
  "a response id another record of the document carries; the rollout indexes its usage records by it";
export const RECORD_FAULT =
  "the retained record is not one the reader wrote, so nothing of it can go back as read";
export const RECORD_LINE_UNSTAMPED =
  "the retained record keeps a line Codex could not have stamped (the rollout name spells its UTC day with four digits, and resume reads a start from 1969-09-26T12:49:58.772Z on), so it is no reading of Codex's own file and goes whole";
export const PART_RECORD_ITEM =
  "a content part's record names the item the part came from or the block it is, and this one names neither";
export const NO_PART_RECORD = "the reader keeps no record on an output part or an action marker";
export const RECORD_KIND =
  "the retained record is of another step kind than the step, so nothing of it can go back as read";
export const ITEM_KINDS =
  "the retained record holds an item of a kind the step's kind does not keep, which would read back as a step of its own";
export const BARE_ITEM_PLACE =
  "the retained harness item (additional_tools, configuration_update, agent_message) reads back as a bare step of the harness's, so it fits the harness's step with no content alone";
export const USAGE_ON_TURN =
  "the retained record carries a usage record, which the reader keeps on a response's record alone";
export const USAGE_ATTACHES =
  "the reader gives a usage line to the response open before it while that response has none, so this kept line, placed inside a response before its usage record, would read back as that response's metrics and model, or split it";
export const UNSPELLED =
  "holds a value JSON would give back changed (a negative zero, an integer past 2^53 - 1, a lone surrogate), and the record cannot stand without it";
export const TOKEN_USAGE_RECORD = "token_usage_record";

/** What the rollout has a place for, per record kind; `extensions` means verbatim's namespace alone. */
export const KEPT = {
  trajectory: [
    "start_time",
    ...OWN_HEADER,
    ...DERIVED_HEADER,
    "error",
    "agent",
    "environments",
    "extensions",
  ],
  error: ["code", "message", "extensions"],
  environment: ["cwd", "extensions"],
  agent: ["name", "version", "model", "system_instructions", "extensions"],
  agentModel: ["name", "provider", "extensions"],
  step: [
    "source",
    "start_time",
    "end_time",
    "content",
    "actions",
    "model",
    "stop_reason",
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
export const CACHE_COUNTS = [
  "cache_read_tokens",
  "cache_write_tokens",
  "reasoning_tokens",
] as const;

export type Out = UnsupportedField[];

// The retained records, held to extension.schema.json and to what JSON gives back before anything reads them:
// heldStep reads every record on a step once, strips each that is not one the reader wrote, and notes its fault
// by the holder left, so every rule after it reads a validated record or none (plan.ts dereferences them as
// the writer does) and a stripped one is refused at its holder once the holder is known to stand.

/** The faults of the records heldStep stripped, by the holder as the rules read it. */
export type Faults = ReadonlyMap<object, string>;

/**
 * The item ids the document writes, counted before any step is judged: `retained` how many holders carry each id
 * as read (kept items, outputs, compaction summaries) and `first` the holder (`<step>:<item>`) that carries it
 * first in document order, `edited` how many actions write each id the reader did not read (a web search's or
 * a null-call_id local shell call's action id that differs from its item's), so a call whose written id another
 * holder carries goes whole in the one pass: an edited call to any other holder, a retained one to the first.
 */
export interface IdCensus {
  readonly retained: ReadonlyMap<string, number>;
  readonly first: ReadonlyMap<string, string>;
  readonly edited: ReadonlyMap<string, number>;
}

/** What the rules read a step by: the step held, the faults of the records stripped from it, the step's position among the trajectory's (the one key the census names its holders by), the document's blobs, and the document's id census. */
export interface Read {
  readonly step: Step;
  readonly faults: Faults;
  readonly position: number;
  readonly blobs: Blobs;
  readonly ids: IdCensus;
}

/** A step as the rules read it, with the faults of the records stripped from its parts and actions. */
export interface Held {
  readonly step: Step;
  readonly faults: Faults;
}

/** A content part that stands, as the rules admitted it, with its content index: a part is judged by its position, never by identity (an edit may place one part object twice). */
export interface Survivor {
  readonly part: ItemPart;
  readonly index: number;
}

// The walk of one step: the step as the rules read it (`read`, with the faults of the records stripped from it),
// the refusals of holding its records and of its own rules, held back until the rules judged over every step have
// run, the parts that survive them, the calls the rules admitted (each with the output that answers it), the
// content indexes of the survivors that would read back as the base part, and why the step goes whole when it
// does. The step, its rules, and what survives them are set again when its record goes late
// (dropBareRecord).
export interface StepWalk {
  readonly position: number;
  read: Read;
  step: Step;
  readonly held: Out;
  rules: Out;
  survivors: readonly Survivor[];
  admitted: readonly AdmittedAction[];
  byText: number[];
  mismarked: number[];
  whole?: string;
}
