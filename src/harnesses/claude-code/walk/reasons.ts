// The words and the tables of the claude-code walk: the reason each rule gives (in the words the refusal carries),
// the keys each row kind keeps, the payloads a part may carry, and the types the rules share. A leaf of the walk,
// so the part rules (parts.ts), the row rules (rows.ts), the step rules (steps.ts) and the trajectory rules
// (walk.ts) read one declaration.

import type { ContentPart } from "../../../atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../atif/document/records.ts";
import { DERIVED_HEADER, OWN_HEADER, type UnsupportedField } from "../../contract/walk/walk.ts";
import { BUILT_KEYS } from "../store/parts.ts";
import type { ResultPlan } from "../store/retained.ts";

export const SUBAGENT_REASON = "subagent";
export const SHAPE_ROW = "api-request-shape";
export const ENVIRONMENT_ATTACHMENT = "environment";
export const RESULT_BLOCK = "tool_result";
export const NAMESPACE = VERBATIM_EXTENSION_NAMESPACE;

// The reason each rule gives, in the words the refusal carries.
export const NO_FIELD = "no row of the store has a field for it";
/** Why a stop reason goes: the row's word for it reads back as the table's word (an API word given as ATIF's, `completed` on a response with calls). */
export function readsBackReason(word: string): string {
  return `would read back as ${JSON.stringify(word)}: the row spells it with the API's word, which reads as that (the end-state table)`;
}

export const RESPONSE_ONLY = "only a response row holds it";
export const ONE_TIME = "a row that is no response carries one time, read as the step's start";
export const ALL_REFUSED = "none of its keys has a field, so the record goes whole";
export const NOT_HARNESS =
  "a compaction is the harness's own boundary row, never a person's or the model's step";
export const BOUNDARY_ONLY = "a compaction's boundary row and summary row hold the summary alone";
export const NOTICE_ONLY =
  "a notice (a system row of a subtype beside the boundary) is restored as read: its step makes no calls, and carries content only where the row's subtype has a text";
export const RESULT_CONTENT =
  "a result block's content is text or blocks, as the reader holds it, so this content would never read back; the block stands without it";
export const NOTICE_TEXT =
  "a notice's text is the row's one string, which one text part gives; more parts, or one of another kind, have no place in the row";
export const NO_BLOCK_LEFT =
  "a response row holds at least one block, and none of this step's would survive";
export const RECORDED_USAGE =
  "a recorded response row writes input_tokens and output_tokens from the step, and this step's metrics would carry no value for one of them";
export const NO_ACTION = "names no action of its step";
export const SECOND_MARKER =
  "names a call another marker of the step already names; the reader gives one call per block, so a second block is a second call";
export const ACTION_ORDER =
  "the reader gives the calls back in the order of their markers in the content, a call no part names after them, and this list orders them otherwise, so the calls go with their markers";
export const OUTPUT_MARKER = "a result's content holds no call, so a marker in it has no block";
export const UNANSWERED_RESULT =
  "a result row carries the flag and the end, and a call without an output writes no result row";
export const FALSE_FLAG =
  "a result row carries is_error only when the call errored, so a false flag reads back as absent";
export const ONE_ROW_END =
  "the response's one row carries one time, which reads back as its start and its end alike";
export const RESULT_END =
  "the step's last row is a result at its own end, which the reader gives back as the step's end";
export const NO_SUCH_CALL =
  "names a call the session does not make; a sidechain's meta file names the call that spawned it";
export const UNDERIVED_STEP =
  "the reader derives it from the step holding the parent action, and this sidechain hangs on no call the session makes";
export const DERIVED_STEP =
  "the reader derives it from the step holding the parent action, which is another step";
export const BELOW_CACHE =
  "input_tokens is below the cached counts, and the row's uncached input cannot be negative";
export const COUNTS_MISSING =
  "a response row writes input_tokens and output_tokens, and this record lacks one, so a zero would stand in; the record goes whole";
export const NAMELESS_MODEL =
  "a response row writes a model by its name, and this record names none, so it goes whole";
export const NO_MODEL =
  "an agent step names no model and the trajectory names none; name one on agent.model";
export const NO_STEP =
  "a session file holds at least one row, and this trajectory has no step left to write";
export const ZERO_COUNT =
  "a zero cache or reasoning count reads back as absent; name no count or a positive one";
export const ABOVE_OUTPUT =
  "reasoning_tokens is above output_tokens, which includes it, so the step reads back with the output raised to it";
export const BOUNDARY_FIELDS =
  "a boundary row writes the compaction's trigger, tokens_before, and tokens_after; this one lacks one, so the step has no row";
export const NO_BLOCK = "has no block in the Messages API";
export const NO_DIGEST =
  "a media block carries its bytes from the document's blob, which only a digest names";
export const NO_BLOB =
  "names a digest no blob of the document has, and a media block carries the bytes";
export const BLOB_SIZE =
  "is not the size of the blob the digest names, which the reader gives back";
export const EMPTY_REASONING =
  "a thinking block carries its text, and this part names none, so it would read back as an empty text";
export const TYPELESS_DATA =
  "the reader keeps a block by its type, and this payload names none, so the row would not read back";
export const RESULT_ROW_OPENING =
  "a person's row opening with a tool_result block is read as a result row, which names no call of this step";
export const EMPTY_LIST = "an empty list the row cannot tell from none; the reader gives none";
export const FROM_SHAPE_ROW =
  "the store's api-request-shape row says what the harness sent, and the writer carries that row, not the field";
export const FROM_ENVIRONMENT_ROW =
  "the store's environment attachment says it, and the writer carries that row, not the field";
export const FROM_LAST_RESPONSE =
  "the reader gives the agent's model as the last response's, and this record names another, or no response writes one";
export const FROM_FIRST_STEP =
  "the reader gives the trajectory's start as its first step's, and this one differs";
export const ONE_ENVIRONMENT = "the store records one environment, the session's";
export const NOT_SIDECHAIN = "a session holds its own sidechains alone";
export const SIDECHAIN_REASON = "a sidechain's reason is subagent, which the reader gives it";
export const UNRENDERED = "attachment renders nothing, so it takes no content";
export const LAYOUT_UNFILLED =
  "attachment renders its parts in its record's fragments, a text per bare string and a block per block of its kind, which the parts left do not fill";
export const BLOCK_TEXT_EXTRAS =
  "a text rendered as a block reads back with the block's type in its extras, so one left without extras would not come back as given";
export const RENDERED_UNFILLED =
  "the fragments render parts the step leaves none for, so the row writes unrendered";
export const EMPTY_ARGUMENTS =
  "an empty arguments object the block cannot tell from none; the reader gives none";
export const SUMMARY_FOLDED =
  "the reader folds a compact summary row after a boundary into that compaction, which names no summary; give the compaction its summary";
export const RESULT_LINE =
  "its result row's line is not past the row holding its call, and the writer lays the rows out by line";
export const SUMMARY_ROW_UNWRITTEN =
  "the compaction names no summary, so its summary row is not written: the retained entry goes by its path and the boundary row stands alone";
export const RESULT_UNHELD =
  "its result row's line stands after the row holding its call, which no retained row of the step holds, so the writer lays the result after the response rendered anew";
export const RECORD_ENCODING =
  "the retained record holds a value no store's encoding gives back as given";
export const UNWRITTEN_RECORD =
  "the call writes no result row (no output, or none of its parts stands), so its retained record would be lost in silence; without the record a result writes fresh";
export const BUILT_KEY =
  "the block takes this field from the part, so the reader gives the part's back, not this one";
export const BARE_BLOCK =
  "a data part's block is written as given and read back bare, so nothing under its namespace comes back";
export const MAIN_META =
  "a sidechain's meta rides beside its transcript; the session has no meta file, so its record carries none";
export const PARTS_PAST_LIMIT =
  "a Bash output past the harness's limit in a form other than one bare text (several parts, a text part with extras, or a block of another kind), whose stored form is unmeasured (GAPS persisted-output); a bare one-text output is cut as measured";
export const MARK_NOT_CARRIED =
  "the row this step writes carries no such mark back: the reader gives the row's own kind to a system step's text, and none to any other";
export const SOURCE_EXTRAS =
  "a media source's extras ride beside its digest as an object with a key; anything else the writer drops";
export const STRING_FRAGMENT = "the row renders its text as a bare string, which carries no extras";
export const TRAILING_DUPLICATE =
  "its uuid is a row the file already writes, and the store indexes rows by uuid; without it the other trailing rows write";
export const CARRIED_ANSWER =
  "a row off the chain answering a call the step leaves unanswered (no output, so no result row): the harness answers the call with it, the first result row in the file, and the reader reads it as the result; without it the call stays unanswered";
/** The kinds of record that carry rows off the chain: a step's, a call's, and the trajectory's (the rows trailing the file). */
export type CarryingRecord = "step" | "action" | "trajectory";
/** Why a record goes whole when every row it carries at one place answers a call left unanswered, by the record's kind. */
export const CARRIED_ANSWERS: Readonly<Record<CarryingRecord, string>> = {
  step: "every row the record carries at one place answers a call the steps leave unanswered (on resume the harness would answer it so), and the record lists the place whole, so it goes; without the record the step writes fresh rows",
  action:
    "every row the record carries at one place answers a call the steps leave unanswered (on resume the harness would answer it so), and the record lists the place whole, so it goes; without the record the result writes fresh",
  trajectory:
    "every row trailing the file answers a call the steps leave unanswered (on resume the harness would answer it so), and the record lists them whole, so it goes; without it the file ends at the last step's rows, and a sidechain writes under its own id",
};
export const META_UNLINKED =
  "the meta file names the call that spawned the sidechain; with no such call standing the sidechain writes none, so its retained meta would be lost";
export const HARNESS_KEY =
  "the namespace's harness names the store that wrote the record by name and version alone, and no row has a field for this key";
export const HARNESS_VALUE =
  "the namespace's harness names the store that wrote the record, claude-code and the version its rows say; another name, or a version that is no string, is no reader's record, and the reader gives the rows' own back";
export const EMPTY_EXTRAS =
  "the reader never writes empty extras: a block with no key beyond the part's own gives none";
export const TEXT_EXTRAS_TYPE =
  "a text's extras carry the block's own keys as the reader writes them, its type text among them; without it, or with another, the reader would give its own";
export const NAMESPACE_KEY =
  "verbatim's namespace holds what the reader wrote there (a record, a trajectory's harness), and no row has a field for this key";
export const TAIL_NOT_TURN =
  "a response or a compaction is no row's tail: the tail rides on the turn read from the blocks after a result row's results";
export const TAIL_WITH_RECORD =
  "a step with rows of its own is no row's tail: the tail rides on a turn whose row the result before it keeps";
export const TAIL_OFF_SHAPE = "the tail is not the shape the reader wrote";
export const TAIL_UNHELD =
  "the tail names no result row a record before it holds, so no written row would take the turn's blocks; without it the turn writes fresh";
export const TAIL_PAST =
  "a step stands between the tail's row and this turn, or a turn took the row's tail already, so the row would carry the blocks back before them; without the tail the turn writes fresh";
export const TAIL_BEHIND =
  "a turn took the tail of a result row after this one in the file, so the row would carry the blocks back before that turn; without the tail the turn writes fresh";
export const RESULT_PLACED =
  "a later block of its row names a call the step's rows place already (its own record, or a block before it), and one block writes a result; without the record the results write fresh";
export const NOTICE_BEHIND =
  "the notice's row sits before a result row whose tail a turn before this step took, so the writer would carry the notice back ahead of that turn; without the record the notice writes fresh";
export const RESULT_LATE =
  "a later result block of its row stands past a block of another kind, where the reader refuses the row; without the record the results write fresh";
export const RESULT_STRAY =
  "a block of its row names no answered call of the step, which the row would be written without; without the record the results write fresh";
export const TAIL_SOURCE =
  "the tail's turn reads with the source its row's marks give, so another source reads back changed; without the tail the turn writes fresh";
export const TAIL_TIME =
  "the tail's turn starts when its row does, at the result's end, so another start reads back changed; without the tail the turn writes fresh";
export const TAIL_EMPTY =
  "a tail with no block left writes nothing into its row, and the turn would vanish; without the tail the turn writes fresh";
export const RESULT_SHARED_END =
  "the result shares its row with another call's, and the row carries one time, the holder's; an end apart from it reads back as the row's";
export const TAIL_RESULT_PART =
  "a tail's blocks go back after its row's results, where a tool_result reads as a result past the row's others and is refused";
export const META_LINK =
  "the meta file names the call that spawned the sidechain from parent_action_id, which the reader takes the link back from; this record names another, or none, so it goes whole";
export const NO_DESTINATION =
  "no record places its transcript, and its id carries a path separator, so it names none under the session folder's subagents/; the sidechain has no file";
export const SYNTHETIC_RESPONSE =
  "the synthetic model marks the harness's own row, which the reader gives back as a system step marked synthetic; a response names the model that wrote it, else the trajectory's stands in";
export const SYNTHETIC_EMPTY =
  "the harness's own response row holds a block, and no part of this step would stand, so the step has no row";
// Claude Code's JSONL keeps a lone surrogate as its escape and a row's timestamp as the text written, so only
// numbers are held to the encoding.
export const LIMITS = { strings: "any", times: "text" } as const;

/** What the rows have a place for, per record kind; `extensions` means verbatim's namespace alone. */
export const KEPT = {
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
export const PART_PAYLOADS: Readonly<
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
export const WRITTEN_HOLDERS: ReadonlySet<string> = new Set([
  "trajectory",
  "steps.#",
  "steps.#.content.#",
  "steps.#.actions.#",
  "steps.#.actions.#.output.#",
]);
/** The environment fields the attachment's snapshot answers for, beside the cwd, which a document may not contradict. */
export const ENVIRONMENT_FIELDS = ["cwd", "os", "os_version", "shell"] as const;
/** The counts a response row always writes, so a response's metrics carry both or none. */
export const USAGE_COUNTS = ["input_tokens", "output_tokens"] as const;
/** The counts a boundary row always writes, so a compaction carries both or has no row. */
export const BOUNDARY_COUNTS = ["tokens_before", "tokens_after"] as const;
/** The counts the row writes as the uncached input's complement, which the input must cover. */
export const CACHE_COUNTS = ["cache_read_tokens", "cache_write_tokens"] as const;
/** The counts whose zero the usage object cannot tell from absence. */
export const ZERO_COUNTS = [...CACHE_COUNTS, "reasoning_tokens"] as const;
/** The fields a result row carries for its call, which a call without a result writes nowhere. */
export const RESULT_FIELDS = ["errored", "end_time"] as const;

export type Out = UnsupportedField[];

/** The step's surviving parts, the markers ATIF appends among them, and its calls once its rules ran: what the rows will hold, which the end rule reads. */
export interface Surviving {
  /** The parts that stand, a marker among them for every call that does, where it stands or after the content. */
  readonly parts: readonly ContentPart[];
  /** The plan of the answered calls' results (resultPlan), over the records the walk left standing. */
  readonly plan: ResultPlan;
}

/**
 * Where a response's end comes from on read back: a row of its own standing last carries the step's end as given;
 * else the last result row's time, unknown where neither the step nor its call names one (the chain's then).
 */
export type EndSource =
  { readonly carried: true } | { readonly carried: false; readonly time: string | undefined };
