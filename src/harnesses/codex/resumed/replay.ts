// Codex's replay of a rollout on resume, ported branch for branch from `ContextManager::reconstruct_rollout` in
// codex-rs/core/src/session/rollout_reconstruction.rs at rust-v0.180.0 (line numbers below are that file's),
// with the history edits it calls into: a rollback (`drop_last_n_user_turns`, context_manager/history.rs), the
// call pairing the prompt normalizes (`ensure_call_outputs_present`, `remove_orphan_outputs` in
// context_manager/normalize.rs), and the user turn boundary (`is_user_turn_boundary`, history.rs) with the
// contextual fragments it reads (context/contextual_user_message.rs). The lines come as the writer lays them, in
// Codex's reading.
//
// A line kind the schema has no shape for (realtime, inter-agent, retained context, security risk, dynamic tools)
// has no input here, and each branch on one is named where it stands; what the request does not carry (turn
// attribution, retained context, guardian history, rejected audio, the last started turn) is not computed.
//
// The count Codex adds for the restored history's items past its usage boundary (`unreportedItems`, history.rs)
// is read here too, from the history as restored.

import { setIn } from "@thi.ng/paths";
import Ajv2020 from "ajv/dist/2020.js";
import { omit } from "es-toolkit";
import { SaxesParser } from "saxes";
import { v5 } from "uuid";
import {
  isJsonObject,
  type JsonObject,
  type JsonValue,
  parsedObject,
} from "../../../shared/json.ts";
import {
  PASSTHROUGH_KEY,
  type PairKind,
  type ResponseItemMetadata,
  type WorldStateLine,
} from "../harness/records.ts";
import { approximateTokens } from "../request/listing.ts";
import { type OriginatedItem, recordList, stringList } from "../request/wire.ts";
import { isBaseFragmentItem, OUTPUT_KIND_BY_CALL, type OutputOfCall } from "../store/items.ts";
import {
  foldWorld,
  kindOf,
  trimLeadingWhiteSpace,
  trimTrailingWhiteSpace,
  trimWhiteSpace,
  uuidSpelled,
} from "../store/util.ts";
import { inputText, truncatedOutputItems, truncatedToTokens } from "./truncate.ts";

// Codex's events on the wire (`EventMsg` in protocol/src/protocol.rs, `rename_all = "snake_case"`, the two turn
// events renamed).
// The two turn events in both spellings the pinned decoder takes (`rename` and `alias` on `EventMsg`).
const TURN_STARTED: ReadonlySet<string> = new Set(["task_started", "turn_started"]);
const TURN_COMPLETE: ReadonlySet<string> = new Set(["task_complete", "turn_complete"]);
const TURN_ABORTED = "turn_aborted";
const USER_MESSAGE = "user_message";
const THREAD_ROLLED_BACK = "thread_rolled_back";
// The prefix the local compaction's summary message opens with (`SUMMARY_PREFIX`, prompts/templates/compact/summary_prefix.md), which `is_summary_message` reads followed by a newline.
const SUMMARY_PREFIX = [
  "Another language model started to solve this problem and produced a summary of its thinking process.",
  "You also have access to the state of the tools that were used by that language model.",
  "Use this to build on the work that has already been done and avoid duplicating work.",
  "Here is the summary produced by the other language model, use the information in this summary to assist with your own analysis:",
].join(" ");
// The namespace of a prompt-only output's id (`SYNTHETIC_OUTPUT_ID_NAMESPACE`, normalize.rs).
const SYNTHETIC_OUTPUT_NAMESPACE = "90d38d3e-6a5b-4d52-bfe2-2f1e634bfac4";
// The content kind of a saved approved-command prefix (`SAVED_PREFIX_KIND`, context/approved_command_prefix_saved.rs).
const SAVED_PREFIX_KIND = "permissions.approved_command_prefix_saved";
// The position of the version nibble in a hyphenated UUID, the one `ContextWindowId::validated` reads as 7.
const VERSION_NIBBLE = 14;
// The developer texts a rollback trims above the cut (`CONTEXTUAL_DEVELOPER_PREFIXES`, core/src/event_mapping.rs
// at the tag, each tag's text from protocol/src/protocol.rs and the context modules), matched at the trimmed start
// ASCII case apart.
const CONTEXTUAL_DEVELOPER_PREFIXES: readonly string[] = [
  "<permissions instructions>",
  "Approved command prefix saved:",
  "<model_switch>",
  "<managed_developer_instructions>",
  "<persistent_mode>",
  "<apps_instructions>",
  "<catalog_apps_instructions>",
  "<collaboration_mode>",
  "<multi_agent_role>",
  "<multi_agent_mode>",
  "<environments_instructions>",
  "<git_attribution>",
  "<plugins_instructions>",
  "<realtime_conversation>",
  "<skills_instructions>",
  "<tools>",
  "<personality_spec>",
  "<token_budget>",
  "<context_window>",
  "<context_window_guidance>",
  "<rollout_budget>",
];
// The markers of the model switch announcement (`ModelSwitchInstructions`, context/model_switch_instructions.rs).
/** The markers around the model switch text (`model_switch_instructions.rs`), which the switch module renders and the replay reads a retained one by. */
export const MODEL_SWITCH_MARKERS = ["<model_switch>", "</model_switch>"] as const;

// The texts a rollback strips from a developer message of the first turn (`ModelSwitchInstructions` and
// `PersistentModeState`, read by `drop_last_n_user_turns`).
const REBUILT_DEVELOPER_MARKERS: readonly (readonly [string, string])[] = [
  MODEL_SWITCH_MARKERS,
  ["<persistent_mode>", "</persistent_mode>"],
];
// The call kinds the replay pairs (`call_key` and `output_key`, normalize.rs L29-57): the writer's one table
// (OUTPUT_KIND_BY_CALL, read off ITEM_KINDS), a local shell call answered as a function call, a tool search as
// its own kind.
const PAIR_BY_CALL: Readonly<Record<string, OutputOfCall>> = OUTPUT_KIND_BY_CALL;
const PAIR_BY_OUTPUT: ReadonlyMap<string, PairKind> = new Map(
  Object.values(PAIR_BY_CALL).map((entry) => [entry.kind, entry.pair]),
);

// The outputs `record_item_with_metadata` truncates (history.rs L911-921): a function call's and a custom tool
// call's; a tool search's output is no payload.
const TRUNCATED_PAIRS: ReadonlySet<PairKind> = new Set(["function", "custom"]);

// `InterAgentCommunication` (protocol/src/protocol.rs L971-987) as serde reads it: `AgentPath`'s grammar
// (protocol/src/agent_path.rs: `/morpheus`, or `/root` with segments of lower-case letters, digits and underscores,
// none of them `root`), the passthrough's typed fields (`InternalChatMessageMetadataPassthrough`,
// protocol/src/models.rs L1084-1123); its three `DefaultOnError` fields read as none on a wrong value, so nothing
// holds them here.
const AGENT_PATH = "^(?:/morpheus|/root(?:/(?!root(?:/|$))[a-z0-9_]+)*)$";
const INTER_AGENT_MESSAGE = {
  type: "object",
  required: ["author", "recipient", "content", "trigger_turn"],
  properties: {
    author: { type: "string", pattern: AGENT_PATH },
    recipient: { type: "string", pattern: AGENT_PATH },
    other_recipients: { type: "array", items: { type: "string", pattern: AGENT_PATH } },
    content: { type: "string" },
    trigger_turn: { type: "boolean" },
    id: { type: ["string", "null"] },
    encrypted_content: { type: ["string", "null"] },
    internal_chat_message_metadata_passthrough: {
      type: ["object", "null"],
      properties: {
        turn_id: { type: ["string", "null"] },
        create_time: { type: ["number", "null"] },
      },
    },
  },
} as const;
const isInterAgentMessage = new Ajv2020({ strict: true }).compile(INTER_AGENT_MESSAGE);

// Blank as quick-xml's `is_blank` reads it (src/de/mod.rs L2148-2150): space, new line, carriage return, tab.
const XML_BLANK = /^[ \t\r\n]*$/;

// `CONTEXTUAL_USER_FRAGMENT_MATCHERS` (context/contextual_user_message.rs L21-34), each by its module's markers:
// the AGENTS.md block (user_instructions.rs), the environment context (world_state/environment.rs), an external
// context (additional_context.rs), a message board notice (agent_message_board_notification.rs), a skill prompt
// (ext/skills/src/fragments.rs, `SkillInstructions`), a user shell command, the aborted-turn notice, a subagent
// notice, the internal model context, the recommended plugins (recommended_plugins_instructions.rs), and the legacy warnings.
const CONTEXTUAL_USER_FRAGMENT_MATCHERS: readonly ((text: string) => boolean)[] = [
  isUserInstructionsText,
  marked("<environment_context>", "</environment_context>"),
  matchesExternalContext,
  marked("<agent_message_board_notification>", "</agent_message_board_notification>"),
  marked("<skill>", "</skill>"),
  marked("<user_shell_command>", "</user_shell_command>"),
  marked("<turn_aborted>", "</turn_aborted>"),
  marked("<subagent_notification>", "</subagent_notification>"),
  matchesInternalModelContext,
  marked("<recommended_plugins>", "</recommended_plugins>"),
  isLegacyWarning,
];

// The markers of the AGENTS.md block (`UserInstructions`, context/user_instructions.rs).
const USER_INSTRUCTIONS_MARKERS = ["# AGENTS.md instructions", "</INSTRUCTIONS>"] as const;

// The markers of a delivered assistant message a `response_item` line retains (rollout_payload.rs L44-45).
const DELIVERY_COMPLETE = "codex:code-mode-delivery:v1:complete";

const DELIVERY_INCOMPLETE = "codex:code-mode-delivery:v1:incomplete:";

// Codex's byte estimate of an image the model sees at any detail but `original` (`RESIZED_IMAGE_BYTES_ESTIMATE`).
const RESIZED_IMAGE_BYTES = 7373n;

/**
 * A history item as the replay holds it: the item with its origin, what Codex's envelope reads beside it (the
 * line's metadata, the item's passthrough), and whether the provider receives it (a stored effort update the
 * harness did not author goes unsent, standing in the replay for its line alone).
 */
export interface ReplayedItem {
  readonly item: OriginatedItem;
  readonly metadata: ResponseItemMetadata | undefined;
  readonly passthrough: JsonObject | undefined;
  readonly sent: boolean;
}

/** The settings Codex restores a turn's previous ones from (`PreviousTurnSettings`): the model and its compaction compatibility hash, where the catalog names one. */
export interface PreviousTurnSettings {
  readonly model: string;
  readonly compHash: string | undefined;
}

/** What a compaction's `resume_metadata` tells the replay (`CompactionResumeMetadata`): the turn that was running, the attribution's turn, and the settings before it. */
export interface ResumeMetadata {
  readonly lastStartedTurnId: string | undefined;
  readonly attributionTurnId: string | undefined;
  readonly previousTurnSettings: PreviousTurnSettings | undefined;
}

/**
 * A rollout line as the replay reads it, one of Codex's `RolloutItem` kinds the plug-in has a shape for: the
 * header with its first window's id, an event, a turn context, a world state, an item, a usage record, or a
 * compaction with its replacement history (always written, the schema requires it), its place in the window chain
 * and its window's id, and its resume metadata where the line has one; a `response_item` line that decodes as a
 * retained delivery record (`RetainedContext`, rollout_payload.rs) is retained context, which the request does not
 * carry.
 */
export type ReplayItem =
  | { readonly kind: "session_meta"; readonly windowId: unknown }
  | { readonly kind: "event"; readonly type: string; readonly payload: JsonObject }
  | {
      readonly kind: "turn_context";
      readonly turnId: string | undefined;
      readonly model: string | undefined;
      readonly compHash?: string | undefined;
    }
  | { readonly kind: "world_state"; readonly line: WorldStateLine }
  | { readonly kind: "response_item"; readonly entry: ReplayedItem }
  | { readonly kind: "retained_context" }
  | { readonly kind: "token_usage" }
  | {
      readonly kind: "compacted";
      readonly replacement: readonly ReplayedItem[];
      readonly windowNumber: number;
      readonly windowId: unknown;
      readonly resume: ResumeMetadata | undefined;
    };

type CompactedItem = Extract<ReplayItem, { kind: "compacted" }>;

/**
 * What the replay leaves for the request: the model-visible history as the prompt normalizes it and as restored
 * before that (what Codex counts), whether a turn reference stands, the previous turn's settings, the world the
 * blocks are compared against, and the context window.
 */
export interface Reconstruction {
  readonly history: OriginatedItem[];
  /** The restored history before the prompt's normalization pairs calls with outputs and drops orphans (`normalize_history` runs at `for_prompt_annotated`, after the pre-sampling count reads `items_since_last_usage`). */
  readonly restored: readonly OriginatedItem[];
  /** The encrypted contents of the reasoning items before the history's last instruction boundary (`get_non_last_reasoning_items_tokens`, history.rs L1358-1382), which Codex's count adds where its last usage did not hold them. */
  readonly retainedReasoning: readonly string[];
  readonly reference: boolean;
  readonly previousTurnSettings: PreviousTurnSettings | undefined;
  readonly world: JsonObject | undefined;
  readonly windowNumber: number;
  readonly windowId: string | undefined;
}

/** The context window as the replay restores it (`ReconstructedWindow`): its number and its id where the stored one is a UUIDv7. */
interface ContextWindow {
  readonly number: number;
  readonly id: string | undefined;
}

// `TurnReferenceContextItem` (L39-53): no turn context seen, a baseline a later compaction cleared, or the latest one.
type Reference = "never" | "cleared" | "latest";

/** `ActiveReplaySegment` (L95-106): the newest in-progress turn of the reverse scan. */
interface Segment {
  turnId: string | undefined;
  turnCompleted: boolean;
  countsAsUserTurn: boolean;
  previousTurnSettings: PreviousTurnSettings | undefined;
  reference: Reference;
  readonly worldReplay: ReplayItem[];
  historyCheckpoint: number | undefined;
  window: ContextWindow | undefined;
}

/** What the reverse scan settles across the segments (L328-334, L546-553). */
interface Scanned {
  historyCheckpoint: number | undefined;
  previousTurnSettings: PreviousTurnSettings | undefined;
  reference: Reference;
  readonly worldReplay: ReplayItem[];
  window: ContextWindow | undefined;
  pendingRollbackTurns: number;
}

/** The first element of an XML text as `HookPromptXml` binds it: its `hook_run_id` attribute and its own text. */
interface HookPromptRoot {
  id: string | undefined;
  text: string;
}

/**
 * What a resumed thread's usage boundary leaves unreported: the history items after its last model-generated
 * item, each estimated by Codex and added to the count, and whether the asked text's estimate counts beside them.
 */
export interface UnreportedItems {
  /** The estimate of the items after the boundary, their model-visible bytes over four each. */
  readonly tokens: bigint;

  /** Whether the asked text's estimate counts: the history has items and no developer message follows the boundary. */
  readonly countsPendingInput: boolean;
}

// `eq_ignore_ascii_case`: the ASCII letters folded, nothing else.
function asciiLower(text: string): string {
  return text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

/**
 * `matches_marked_text` (context-fragments/src/fragment.rs L163-177): the text opens, after leading white space,
 * with the start marker and closes, before trailing white space, with the end marker, ASCII case apart.
 */
export function matchesMarked(text: string, [open, close]: readonly [string, string]): boolean {
  if (open === "" || close === "") return false;

  const led = trimLeadingWhiteSpace(text);
  const starts = asciiLower(led.slice(0, open.length)) === asciiLower(open);
  const trimmed = trimTrailingWhiteSpace(led);
  const ends =
    asciiLower(trimmed.slice(Math.max(0, trimmed.length - close.length))) === asciiLower(close);

  return starts && ends;
}

function marked(open: string, close: string): (text: string) => boolean {
  return (text) => matchesMarked(text, [open, close]);
}

// `AdditionalContextState::matches_user_text` (context/world_state/additional_context.rs L96-101).
// saxes, which reads the hook prompt below, refuses a bare `&` or `<` in the body (`<external_notes>a & b</external_notes>`
// is an unclosed tag to it), where Codex matches the text by its slices.
function matchesExternalContext(text: string): boolean {
  const rest = trimWhiteSpace(text);
  if (!rest.startsWith("<external_")) return false;

  const [key, ...after] = rest.slice("<external_".length).split(">");
  if (after.length === 0 || key === undefined) return false;

  return after.join(">").endsWith(`</external_${key}>`);
}

// `is_valid_source` (context/internal_model_context.rs): an ASCII lower-case letter, then letters, digits and underscores.
function isValidSource(source: string): boolean {
  return /^[a-z][a-z0-9_]*$/.test(source);
}

// `InternalModelContextFragment::matches_text` (context/internal_model_context.rs L98-127): the legacy goal
// context, or `<codex_internal_context source="<source>">` with a valid source and the closing tag at the end.
function matchesInternalModelContext(text: string): boolean {
  const trimmed = trimWhiteSpace(text);
  if (trimmed.startsWith("<goal_context>") && trimmed.endsWith("</goal_context>")) return true;

  const opened = "<codex_internal_context";
  const attribute = ' source="';
  if (!trimmed.startsWith(opened + attribute)) return false;

  const rest = trimmed.slice(opened.length + attribute.length);
  const end = rest.indexOf('">');
  if (end < 0) return false;

  return (
    isValidSource(rest.slice(0, end)) && rest.slice(end + 2).endsWith("</codex_internal_context>")
  );
}

// `is_legacy_warning` (context/contextual_user_message.rs L36-45): three warnings older rollouts stored as user messages.
function isLegacyWarning(text: string): boolean {
  const trimmed = trimWhiteSpace(text);

  return (
    trimmed.startsWith(
      "Warning: The maximum number of unified exec processes you can keep open is",
    ) ||
    (trimmed.startsWith("Warning: apply_patch was requested via ") &&
      trimmed.endsWith("Use the apply_patch tool instead of exec_command.")) ||
    trimmed.startsWith("Warning: Your account was flagged for potentially high-risk cyber activity")
  );
}

// The first element of `text` as quick-xml's `from_str` binds `HookPromptXml` (quick-xml 0.41.0, src/de/mod.rs
// and src/de/map.rs): its attributes, and its text as the deserializer hands it to the struct: the text, CDATA and
// entity runs between two tags merge into one `$text` (`drain_text`; a comment or an instruction between them
// splits nothing), a blank run is skipped (`skip_whitespaces`), a child element is a field the struct does not
// name and is passed over with its content, and a second run after it is a duplicate `$text` field serde refuses.
// Nothing is read past the element's close; none where the element never closes or saxes refuses the tokens
// before that (an undefined entity, a stray tag), as quick-xml does. A fault after the close is text quick-xml
// never reads, except the close tag's own: saxes pops the root and reports it closed before it compares the two
// names (`closeTag`, saxes.js), so an error at the position the root closed at is a mismatched end tag, which
// quick-xml refuses as ill-formed (`check_end_names`).
function firstRoot(text: string): HookPromptRoot | undefined {
  const parser = new SaxesParser({ xmlns: false });
  let depth = 0;
  let closed = false;
  let closedAt = -1;
  let failed = false;
  let id: string | undefined;
  const runs: string[] = [];
  let run: string | undefined;
  const endRun = () => {
    if (run !== undefined && !XML_BLANK.test(run)) runs.push(run);
    run = undefined;
  };
  const addText = (chunk: string) => {
    if (!closed && depth === 1) run = (run ?? "") + chunk;
  };
  parser.on("error", () => {
    if (!closed || parser.position === closedAt) failed = true;
  });
  parser.on("opentag", (tag) => {
    if (closed) return;
    depth += 1;
    if (depth === 1) id = tag.attributes.hook_run_id;
    else if (depth === 2) endRun();
  });
  parser.on("closetag", () => {
    if (closed) return;
    depth -= 1;
    if (depth === 0) {
      endRun();
      closed = true;
      closedAt = parser.position;
    }
  });
  parser.on("text", addText);
  parser.on("cdata", addText);
  parser.write(text).close();
  const [only] = runs;

  return closed && !failed && only !== undefined && runs.length === 1
    ? { id, text: only }
    : undefined;
}

// `parse_hook_prompt_fragment` (protocol/src/items.rs L869-877): the trimmed text opens with one XML element
// carrying a non-blank `hook_run_id` attribute and a text (`HookPromptXml`'s two fields, neither defaulted;
// quick-xml binds the first element whatever its name, the struct's `rename = "hook_prompt"` notwithstanding).
function isHookPromptFragment(text: string): boolean {
  const root = firstRoot(trimWhiteSpace(text));

  return root !== undefined && typeof root.id === "string" && trimWhiteSpace(root.id) !== "";
}

/** `UserInstructions::matches_text`: the AGENTS.md block by its markers. */
export function isUserInstructionsText(text: string): boolean {
  return matchesMarked(text, USER_INSTRUCTIONS_MARKERS);
}

/** `ModelSwitchInstructions::matches_text`: the model switch announcement by its markers. */
export function isModelSwitchText(text: string): boolean {
  return matchesMarked(text, MODEL_SWITCH_MARKERS);
}

/**
 * Whether a `response_item` line decodes as a retained delivery record rather than an item (`From<RolloutItemWire>
 * for RolloutItem`, rollout_payload.rs L417-450): an assistant message of one output text whose passthrough names
 * a turn, with a `user_input_order` and a delivery marker in its metadata.
 */
export function isRetainedDelivery(entry: ReplayedItem): boolean {
  const { item } = entry.item;
  const [only, ...more] = contentOf(item);
  const marker = entry.metadata?.delivered_assistant_message;

  return (
    item.type === "message" &&
    item.role === "assistant" &&
    more.length === 0 &&
    isJsonObject(only) &&
    only.type === "output_text" &&
    typeof only.text === "string" &&
    typeof entry.passthrough?.turn_id === "string" &&
    typeof entry.metadata?.user_input_order === "number" &&
    typeof marker === "string" &&
    (marker === DELIVERY_COMPLETE || marker.startsWith(DELIVERY_INCOMPLETE))
  );
}

function contentOf(item: JsonObject): JsonValue[] {
  return Array.isArray(item.content) ? item.content : [];
}

/** `is_contextual_user_fragment` (contextual_user_message.rs L97-102): an input text that is a hook prompt or one of the standard contextual texts. */
export function isContextualUserFragment(part: JsonValue): boolean {
  const text = inputText(part);
  if (text === undefined) return false;

  return (
    isHookPromptFragment(text) || CONTEXTUAL_USER_FRAGMENT_MATCHERS.some((matches) => matches(text))
  );
}

// `is_contextual_user_message_content` (event_mapping.rs L61-63): one contextual part makes the message contextual.
function isContextualUserMessageContent(content: readonly JsonValue[]): boolean {
  return content.some(isContextualUserFragment);
}

// `InterAgentCommunication::is_message_content` (protocol/src/protocol.rs L1094-1106): one text part whose text
// deserializes as the struct (INTER_AGENT_MESSAGE).
function isInterAgentInstructionContent(content: readonly JsonValue[]): boolean {
  const [only, ...more] = content;
  if (more.length > 0 || !isJsonObject(only) || typeof only.text !== "string") return false;
  if (only.type !== "input_text" && only.type !== "output_text") return false;

  const message = parsedObject(only.text);

  return message !== undefined && isInterAgentMessage(message);
}

/**
 * `is_user_turn_boundary` (context_manager/history.rs L1843-1859): an agent message (no input here: the schema has
 * no such item kind), a user message no part of which is contextual and none of which opens the local compaction's
 * summary, or an assistant message that is an inter-agent instruction.
 */
export function isUserTurnBoundary(item: JsonObject): boolean {
  if (item.type === "agent_message") return true;
  if (item.type !== "message") return false;

  const content = contentOf(item);
  if (item.role === "user") {
    return (
      !isContextualUserMessageContent(content) &&
      !content.some((part) => inputText(part)?.startsWith(`${SUMMARY_PREFIX}\n`) === true)
    );
  }

  return item.role === "assistant" && isInterAgentInstructionContent(content);
}

// `is_instruction_turn_boundary` (history.rs L1861-1867): a session-end realtime input is saved context, no boundary.
function isInstructionTurnBoundary(entry: ReplayedItem): boolean {
  return entry.metadata?.realtime_session_end_input !== true && isUserTurnBoundary(entry.item.item);
}

function isEvent(item: ReplayItem, type: string): item is Extract<ReplayItem, { kind: "event" }> {
  return item.kind === "event" && item.type === type;
}

// An event's turn id as Codex's structs read it: a string, or none where the struct takes an Option (the rollout
// schema holds each event the replay reads to its struct's fields, so a required id is never missing here).
function turnIdOf(payload: JsonObject): string | undefined {
  return typeof payload.turn_id === "string" ? payload.turn_id : undefined;
}

// `turn_ids_are_compatible` (L121-124): either side unknown, or the two equal.
function compatible(active: string | undefined, item: string | undefined): boolean {
  return active === undefined || item === undefined || active === item;
}

// `ContextWindowId::validated`: a 128-bit value in any spelling whose version nibble is 7, in its hyphenated spelling.
function validatedWindowId(stored: unknown): string | undefined {
  const spelled = typeof stored === "string" ? uuidSpelled(stored) : undefined;

  return spelled !== undefined && spelled[VERSION_NIBBLE] === "7" ? spelled : undefined;
}

// `reconstructed_window_from_compaction` (L727-743): the compaction's number, its window id where valid.
function windowFromCompaction(compacted: CompactedItem): ContextWindow {
  return { number: compacted.windowNumber, id: validatedWindowId(compacted.windowId) };
}

// `reconstructed_window_from_session_context_window` (L745-755): window 0 under the header's id, none where the id is no UUIDv7.
function windowFromHeader(windowId: unknown): ContextWindow | undefined {
  const id = validatedWindowId(windowId);

  return id === undefined ? undefined : { number: 0, id };
}

function newSegment(): Segment {
  return {
    turnId: undefined,
    turnCompleted: false,
    countsAsUserTurn: false,
    previousTurnSettings: undefined,
    reference: "never",
    worldReplay: [],
    historyCheckpoint: undefined,
    window: undefined,
  };
}

/**
 * `select_input_compaction` (L66-93): the newest compaction bounds the replay when it carries a replacement
 * history and a window number (every written one does; the schema requires both) and, outside the paginated
 * mode, resume metadata; else the replay covers every line.
 */
function inputCheckpoint(items: readonly ReplayItem[], paginated: boolean): number | undefined {
  const newest = items.findLastIndex((item) => item.kind === "compacted");
  if (newest < 0) return undefined;

  const compacted = items[newest] as CompactedItem;

  return compacted.resume === undefined && !paginated ? undefined : newest;
}

/**
 * The reverse scan (L283-544) over the replayed lines: each turn-start event closes the segment it opened,
 * matched by turn id; a compaction, an event, a turn context, a world line or an item joins the newest open
 * segment. The segments finalize newest first, the trailing one (the lines before the oldest start) last.
 */
class ReverseScan {
  readonly scanned: Scanned = {
    historyCheckpoint: undefined,
    previousTurnSettings: undefined,
    reference: "never",
    worldReplay: [],
    window: undefined,
    pendingRollbackTurns: 0,
  };
  readonly #lateCompleted = new Set<string>();
  // `checkpoint_turn_id` (L319-326): the compaction's running turn, else its attribution's.
  readonly #checkpointTurnId: string | undefined;
  // `started_turn_ids` (L284-306): the start events' turn ids, the newest not yet passed peeked at before each line.
  readonly #started: (string | undefined)[];
  #nextStart: number;
  #active: Segment | undefined;

  constructor(replayItems: readonly ReplayItem[], resume: ResumeMetadata | undefined) {
    this.#checkpointTurnId = resume?.lastStartedTurnId ?? resume?.attributionTurnId;
    this.#started = replayItems.flatMap((item) =>
      item.kind === "event" && TURN_STARTED.has(item.type) ? [turnIdOf(item.payload)] : [],
    );
    this.#nextStart = this.#started.length - 1;
  }

  /** The newest open segment, opened here where none is. */
  #segment(): Segment {
    this.#active ??= newSegment();

    return this.#active;
  }

  #precedingTurnId(): string | undefined {
    return this.#nextStart < 0 ? this.#checkpointTurnId : this.#started[this.#nextStart];
  }

  /**
   * `finalize_active_segment` (L126-188): a segment a rollback drops counts down the turns to drop and settles
   * nothing; otherwise it holds a context baseline when it counts as a user turn or carries a full snapshot after
   * its latest compaction, and the newest surviving values win: the world lines, the history checkpoint, the
   * window, the previous turn's settings under a baseline, the reference under a baseline or an explicit clearing.
   */
  #finalize(segment: Segment): void {
    const { scanned } = this;
    if (scanned.pendingRollbackTurns > 0) {
      if (segment.countsAsUserTurn) scanned.pendingRollbackTurns -= 1;

      return;
    }

    const afterCompaction = segment.worldReplay.findIndex((item) => item.kind === "compacted");
    const recent =
      afterCompaction < 0 ? segment.worldReplay : segment.worldReplay.slice(0, afterCompaction);
    const hasBaseline =
      segment.countsAsUserTurn ||
      recent.some((item) => item.kind === "world_state" && item.line.payload.full);
    scanned.worldReplay.push(...segment.worldReplay);

    scanned.historyCheckpoint ??= segment.historyCheckpoint;
    scanned.window ??= segment.window;
    if (scanned.previousTurnSettings === undefined && hasBaseline) {
      scanned.previousTurnSettings = segment.previousTurnSettings;
    }
    if (scanned.reference === "never" && (hasBaseline || segment.reference === "cleared")) {
      scanned.reference = segment.reference;
    }
  }

  // L345-371: a compaction clears an older baseline unless a newer turn context in the segment re-set it.
  #compaction(item: CompactedItem, index: number): void {
    const segment = this.#segment();
    segment.worldReplay.push(item);
    segment.window ??= windowFromCompaction(item);
    if (segment.reference === "never") segment.reference = "cleared";
    segment.historyCheckpoint ??= index;
  }

  // L379-396: a completion of another turn than the one running finished late (a stop hook).
  #completion(turnId: string | undefined): void {
    if (turnId === undefined) return;
    if (!compatible(this.#precedingTurnId(), turnId)) {
      this.#lateCompleted.add(turnId);

      return;
    }

    const segment = this.#segment();
    segment.turnCompleted = true;
    segment.turnId ??= turnId;
  }

  // L397-416: an abort names its turn where it has one; an unmatched abort is skipped.
  #abort(turnId: string | undefined): void {
    if (!compatible(this.#precedingTurnId(), turnId)) return;
    if (this.#active !== undefined) this.#active.turnId ??= turnId;
    else if (turnId !== undefined) this.#active = { ...newSegment(), turnId };
  }

  // L457-499: the oldest boundary of the active segment, when the turn ids agree; the attribution it carries is
  // not in the request.
  #start(turnId: string | undefined): void {
    this.#nextStart -= 1;
    const active = this.#active;
    if (active === undefined || !compatible(active.turnId, turnId)) return;

    active.turnId ??= turnId;
    this.#active = undefined;
    this.#finalize(active);
  }

  #event(item: Extract<ReplayItem, { kind: "event" }>): void {
    const turnId = turnIdOf(item.payload);
    // L372-378: a rollback drops the next finalized user-turn segments.
    if (item.type === THREAD_ROLLED_BACK) {
      this.scanned.pendingRollbackTurns += rolledBackTurns(item.payload);
    } else if (TURN_COMPLETE.has(item.type)) this.#completion(turnId);
    else if (item.type === TURN_ABORTED) this.#abort(turnId);
    // L417-424: a user message event makes the segment a user turn.
    else if (item.type === USER_MESSAGE) this.#segment().countsAsUserTurn = true;
    else if (TURN_STARTED.has(item.type)) this.#start(turnId);
    // L511: any other event is nothing to the replay.
  }

  // L425-451: a turn context's settings and baseline count when its turn id is compatible with the segment's.
  #turnContext(item: Extract<ReplayItem, { kind: "turn_context" }>): void {
    const segment = this.#segment();
    segment.turnId ??= item.turnId;
    if (!compatible(segment.turnId, item.turnId)) return;

    segment.previousTurnSettings =
      item.model === undefined ? undefined : { model: item.model, compHash: item.compHash };
    if (segment.reference === "never") segment.reference = "latest";
  }

  /** One line, newest first; `index` is its place among the replayed lines. */
  take(item: ReplayItem, index: number): void {
    if (item.kind === "compacted") this.#compaction(item, index);
    else if (item.kind === "event") this.#event(item);
    else if (item.kind === "turn_context") this.#turnContext(item);
    // L452-456.
    else if (item.kind === "world_state") this.#segment().worldReplay.push(item);
    // L500-505.
    else if (item.kind === "response_item") {
      const segment = this.#segment();
      segment.countsAsUserTurn ||= isInstructionTurnBoundary(item.entry);
    }
    // L512-518: a header, a usage record and a retained context record are nothing to the scan.
  }

  /**
   * L522-544: the trailing segment, the lines before the oldest start, completed late or not at all; a companion
   * turn context under a resumed compaction restores the baseline alone, its settings newer than the compaction's
   * only once its turn completed.
   */
  finish(resume: ResumeMetadata | undefined): Scanned {
    const active = this.#active;
    if (active === undefined) return this.scanned;

    const turnId = active.turnId ?? this.#checkpointTurnId;
    active.turnCompleted ||= turnId !== undefined && this.#lateCompleted.has(turnId);
    if (resume !== undefined && !active.turnCompleted) active.previousTurnSettings = undefined;
    this.#active = undefined;
    this.#finalize(active);

    return this.scanned;
  }
}

function scan(replayItems: readonly ReplayItem[], resume: ResumeMetadata | undefined): Scanned {
  const reverse = new ReverseScan(replayItems, resume);
  for (let index = replayItems.length - 1; index >= 0; index -= 1) {
    reverse.take(replayItems[index] as ReplayItem, index);
  }

  return reverse.finish(resume);
}

// `ThreadRolledBackEvent.num_turns` (protocol.rs), a u32: the rollout schema holds the line to it, so a count off
// the type is refused at admission by its path, never read here.
function rolledBackTurns(payload: JsonObject): number {
  return Number(payload.num_turns);
}

// `RetainedInputSource::from(metadata).acceptance_order()` (history/src/retained_context.rs L71-93): the item's
// `user_input_order`, none for an inherited user message.
function acceptanceOrder(entry: ReplayedItem): number | undefined {
  const metadata = entry.metadata;
  if (metadata?.inherited_user_message === true) return undefined;

  return typeof metadata?.user_input_order === "number" ? metadata.user_input_order : undefined;
}

// `ResponseItem::turn_id` (protocol/src/models.rs L1617-1621): the passthrough's non-empty turn id.
function itemTurnId(entry: ReplayedItem): string | undefined {
  const turnId = entry.passthrough?.turn_id;

  return typeof turnId === "string" && turnId !== "" ? turnId : undefined;
}

function isMessageOf(entry: ReplayedItem, role: string): boolean {
  return entry.item.item.type === "message" && entry.item.item.role === role;
}

// `is_contextual_dev_fragment` (event_mapping.rs L79-90): an input text opening with one of the developer prefixes.
function isContextualDevFragment(part: JsonValue): boolean {
  const text = inputText(part);
  if (text === undefined) return false;

  const led = asciiLower(trimLeadingWhiteSpace(text));

  return CONTEXTUAL_DEVELOPER_PREFIXES.some((prefix) => led.startsWith(asciiLower(prefix)));
}

// `contextual_dev_fragments` (event_mapping.rs L67-77): a part by its stamped kind, else by its text; the kinds
// list read as the `DefaultOnError` field it is (wire.ts `stringList`).
function contextualDevCount(entry: ReplayedItem): number {
  const kinds = stringList(entry.passthrough?.content_item_kinds) ?? [];

  return contentOf(entry.item.item).filter(
    (part, index) => kinds[index] === SAVED_PREFIX_KIND || isContextualDevFragment(part),
  ).length;
}

/**
 * `trim_pre_turn_context_updates` (history.rs L1457-1500): the contextual developer and user items right above
 * the cut go with the turn, never past the first instruction turn or a session-end realtime input. A mixed
 * developer bundle clears the replay history's own reference there, which the session replaces with the scan's
 * (`apply_rollout_reconstruction`, session/mod.rs), so it reaches no request.
 */
function trimPreTurnContextUpdates(
  history: readonly ReplayedItem[],
  first: number,
  cut: number,
): number {
  let at = cut;
  while (at > first) {
    const previous = history[at - 1] as ReplayedItem;
    if (previous.metadata?.realtime_session_end_input === true) break;

    if (isMessageOf(previous, "developer")) {
      if (contextualDevCount(previous) === 0) break;

      at -= 1;
    } else if (
      isMessageOf(previous, "user") &&
      isContextualUserMessageContent(contentOf(previous.item.item))
    ) {
      at -= 1;
    } else {
      break;
    }
  }

  return at;
}

// A passthrough's per-element lists (the kinds, the provenance) cut to the kept element indices, as
// `set_annotated_content` writes them back after `to_annotated_content` zipped them with the elements: a list that
// reads as none (`DefaultOnError`) is a `None` field serde leaves out, an element past a list's end read as none
// leaves nothing behind.
function keptPassthrough(
  passthrough: JsonObject | undefined,
  kept: readonly number[],
): JsonObject | undefined {
  if (passthrough === undefined) return undefined;

  const lists: Record<string, readonly JsonValue[] | undefined> = {
    content_item_kinds: stringList(passthrough.content_item_kinds),
    content_item_metadata: recordList(passthrough.content_item_metadata),
  };
  const cut = Object.entries(lists).flatMap(([key, list]) =>
    list === undefined
      ? []
      : [[key, kept.flatMap((index) => (index < list.length ? [list[index] as JsonValue] : []))]],
  );

  return { ...omit(passthrough, Object.keys(lists)), ...Object.fromEntries(cut) };
}

// The developer messages of the first turn without their model switch and persistent mode texts, which Codex
// rebuilds from the next step's settings (history.rs L1261-1284): the content, its kinds and its provenance are
// filtered as one annotated list; one emptied goes whole.
function withoutRebuiltTexts(entry: ReplayedItem): ReplayedItem | undefined {
  const item = entry.item.item;
  const content = contentOf(item);
  const kept = content.flatMap((part, index) => {
    const text = inputText(part);
    const rebuilt =
      text !== undefined &&
      REBUILT_DEVELOPER_MARKERS.some((markers) => matchesMarked(text, markers));

    return rebuilt ? [] : [index];
  });
  if (kept.length === 0) return undefined;
  if (kept.length === content.length) return entry;

  const embedded = isJsonObject(item[PASSTHROUGH_KEY]) ? item[PASSTHROUGH_KEY] : undefined;
  const stripped: JsonObject = {
    ...item,
    content: kept.map((index) => content[index] as JsonValue),
    ...(embedded === undefined
      ? {}
      : { [PASSTHROUGH_KEY]: keptPassthrough(embedded, kept) as JsonValue }),
  };

  return {
    ...entry,
    item: {
      ...entry.item,
      item: stripped,
      parts: kept.map((index) => entry.item.parts[index]),
      baseFragment: isBaseFragmentItem(stripped),
    },
    passthrough: keptPassthrough(entry.passthrough, kept),
  };
}

/**
 * `drop_last_n_user_turns` (history.rs L1209-1313): the newest `turns` instruction turns go, with the contextual
 * items right above the cut; past the count, every turn goes and the session prefix before the first stays. The
 * cut's acceptance order bounds the surviving assistant messages and calls; a cut at the first turn strips the
 * rebuilt texts from that turn's developer messages. The retained context and the review history Codex rolls
 * back beside the items are not in the request.
 */
export function dropLastUserTurns(history: readonly ReplayedItem[], turns: number): ReplayedItem[] {
  if (turns === 0) return [...history];

  // `user_message_positions` (history.rs L1873-1881).
  const positions = history.flatMap((entry, index) =>
    isInstructionTurnBoundary(entry) ? [index] : [],
  );
  const [first] = positions;
  if (first === undefined) return [...history];

  const cut = turns >= positions.length ? first : (positions[positions.length - turns] as number);
  const cutEntry = history[cut] as ReplayedItem;
  const boundary = acceptanceOrder(cutEntry);
  const trimmed = trimPreTurnContextUpdates(history, first, cut);
  const retained = history.slice(0, trimmed).filter((entry) => {
    const bounded =
      boundary !== undefined &&
      (isMessageOf(entry, "assistant") || entry.item.item.type === "function_call");
    const order = acceptanceOrder(entry);

    return !(bounded && order !== undefined && order >= boundary);
  });
  const firstTurnId = itemTurnId(history[first] as ReplayedItem);
  if (trimmed !== first || firstTurnId === undefined) return retained;

  return retained.flatMap((entry) => {
    if (!isMessageOf(entry, "developer") || itemTurnId(entry) !== firstTurnId) return [entry];

    const stripped = withoutRebuiltTexts(entry);

    return stripped === undefined ? [] : [stripped];
  });
}

// `call_key` and `output_key` (normalize.rs L29-57): a call id scoped to its pair kind, by PAIR_BY_CALL.
function callKey(item: JsonObject): `${PairKind}:${string}` | undefined {
  const pair = PAIR_BY_CALL[String(item.type)]?.pair;

  return pair === undefined || typeof item.call_id !== "string"
    ? undefined
    : `${pair}:${item.call_id}`;
}

function outputKey(item: JsonObject): `${PairKind}:${string}` | undefined {
  const pair = PAIR_BY_OUTPUT.get(String(item.type));

  return pair === undefined || typeof item.call_id !== "string"
    ? undefined
    : `${pair}:${item.call_id}`;
}

// `synthetic_output_id` (normalize.rs L178-187): `<prefix>_` and the v5 UUID of `<prefix>:<call item id>` under
// the synthetic namespace; none for a call without an id.
function syntheticOutputId(prefix: string, call: JsonObject): Record<string, string> {
  const id = typeof call.id === "string" && call.id !== "" ? call.id : undefined;

  return id === undefined
    ? {}
    : { id: `${prefix}_${v5(`${prefix}:${id}`, SYNTHETIC_OUTPUT_NAMESPACE)}` };
}

// The output `ensure_call_outputs_present` inserts after an unanswered call (normalize.rs L109-163), in the key
// order `ResponseItem` serializes (protocol/src/models.rs): an aborted text for a function or custom call, a
// completed client search of no tools for a tool search call.
function abortedOutput(call: JsonObject, pair: OutputOfCall): JsonObject {
  const head = {
    type: pair.kind,
    ...syntheticOutputId(pair.prefix, call),
    call_id: String(call.call_id),
  };
  if (pair.pair === "search")
    return { ...head, status: "completed", execution: "client", tools: [] };

  return { ...head, output: "aborted" };
}

/**
 * `ensure_call_outputs_present` (normalize.rs L93-174), run when the prompt is built (`for_prompt_annotated`,
 * history.rs): every call gets an output of its kind right after it where the history holds none; the output
 * takes the call's origin, since it answers the call's action. The release binary logs the missing output and
 * goes on (`error_or_panic` panics in debug builds alone).
 */
export function withCallOutputs(history: readonly OriginatedItem[]): OriginatedItem[] {
  const answered = new Set(history.flatMap((entry) => outputKey(entry.item) ?? []));

  return history.flatMap((entry) => {
    const key = callKey(entry.item);
    const pair = PAIR_BY_CALL[String(entry.item.type)];
    if (key === undefined || pair === undefined || answered.has(key)) return [entry];

    return [
      entry,
      {
        item: abortedOutput(entry.item, pair),
        origin: entry.origin,
        parts: [],
        baseFragment: false,
      },
    ];
  });
}

/**
 * `remove_orphan_outputs` (normalize.rs L189-231): an output whose call the history lacks goes, except a server
 * tool search's, which stands alone.
 */
export function withoutOrphanOutputs(history: readonly OriginatedItem[]): OriginatedItem[] {
  const called = new Set(history.flatMap((entry) => callKey(entry.item) ?? []));

  return history.filter((entry) => {
    const key = outputKey(entry.item);
    if (key === undefined || called.has(key)) return true;

    return entry.item.type === "tool_search_output" && entry.item.execution === "server";
  });
}

// The world the surviving lines leave (L670-701): the records chronological, a compaction resetting the baseline,
// a full line replacing it, a patch merged over it and dropped without one. A patch before the newest surviving
// full line leaves no trace in the result, so the fold starts at that line (and json-merge-patch's unrepresentable
// keys in an earlier patch refuse nothing).
function worldOf(replay: readonly ReplayItem[]): JsonObject | undefined {
  const after = replay.slice(replay.findLastIndex((item) => item.kind === "compacted") + 1);
  const newest = after.findLastIndex(
    (item) => item.kind === "world_state" && item.line.payload.full,
  );
  if (newest < 0) return undefined;

  return foldWorld(
    after.slice(newest).flatMap((item) => (item.kind === "world_state" ? [item.line] : [])),
  );
}

// `record_item_with_metadata` (history.rs L911-921) truncates a tool output as the item joins the history on
// replay (`truncate_function_output_payload`), unless the line's metadata says the audio budget was applied
// already (`tool_audio_budget_applied`): under the budget the line persisted (`fallback_token_limit_override`,
// read as `history_truncation_token_limit`) a string body is cut to it and a list body charged against it; under
// the thread's own limit, which is not modelled, a list body loses its empty `input_text` elements alone, every
// output the probe recorded being within it. A checkpoint's replacement history is installed whole
// (`replace_annotated`).
function recordedOutput(entry: ReplayedItem): ReplayedItem {
  const { item } = entry.item;
  const pair = PAIR_BY_OUTPUT.get(String(item.type));
  const budgeted = entry.metadata?.tool_audio_budget_applied === true;
  if (budgeted || pair === undefined || !TRUNCATED_PAIRS.has(pair)) return entry;

  const limit = entry.metadata?.fallback_token_limit_override;
  if (typeof item.output === "string") {
    return limit === undefined
      ? entry
      : setIn(entry, ["item", "item", "output"], truncatedToTokens(item.output, limit));
  }
  if (!Array.isArray(item.output)) return entry;

  const stored = item.output;
  const output =
    limit === undefined
      ? stored.filter((element) => inputText(element) !== "")
      : truncatedOutputItems(stored, limit);
  // A kept element is the stored object itself, so an output cut nowhere reads element for element.
  const unchanged =
    output.length === stored.length && output.every((element, index) => element === stored[index]);

  return unchanged ? entry : setIn(entry, ["item", "item", "output"], output);
}

// L563-656: the checkpoint's replacement history, then the lines after it: an item joins, a compaction with a
// replacement history belongs to a rolled-back turn and is passed over (one without is no written line: the
// schema requires the history, so the legacy rebuild of L625-640 has no input here), a rollback drops turns, a
// retained context record is bookkeeping the request does not carry (L610-612). The checkpoint's replacement
// history is installed whole (`replace_annotated`); an unsent item of the suffix never joins
// (`record_item_with_metadata` refuses it before recording, history.rs L903), so a rollback's trim reads past its
// line as Codex does.
function replayedHistory(
  items: readonly ReplayItem[],
  historyAt: number | undefined,
): ReplayedItem[] {
  let history: ReplayedItem[] =
    historyAt === undefined ? [] : [...(items[historyAt] as CompactedItem).replacement];
  for (const item of items.slice(historyAt === undefined ? 0 : historyAt + 1)) {
    if (item.kind === "response_item") {
      if (item.entry.sent) history.push(recordedOutput(item.entry));
    } else if (isEvent(item, THREAD_ROLLED_BACK)) {
      history = dropLastUserTurns(history, rolledBackTurns(item.payload));
    }
  }

  return history;
}

// `get_non_last_reasoning_items_tokens` (history.rs L1358-1382) reads the items before the last instruction
// boundary (`is_instruction_turn_boundary`, a session-end realtime input no boundary) and takes each reasoning
// item's encrypted content; a plaintext one counts for nothing (L1699-1702).
function retainedReasoningOf(history: readonly ReplayedItem[]): string[] {
  const boundary = history.findLastIndex(isInstructionTurnBoundary);
  if (boundary < 0) return [];

  return history.slice(0, boundary).flatMap(({ item }) => {
    const encrypted = item.item.encrypted_content;

    return item.item.type === "reasoning" && typeof encrypted === "string" ? [encrypted] : [];
  });
}

// L703-708: the window the checkpoint or the newest surviving segment restored, else the first header's (L259-274:
// it stands where no compaction lacks a window number, and none written does; the first header is the resumed
// file's, which the paginated loader prepends to a lineage), else the count of compactions with no id.
function windowOf(
  items: readonly ReplayItem[],
  checkpoint: number | undefined,
  scanned: Scanned,
): ContextWindow {
  const restored =
    checkpoint === undefined
      ? scanned.window
      : windowFromCompaction(items[checkpoint] as CompactedItem);
  const header = items.find((item) => item.kind === "session_meta");
  const initial = header === undefined ? undefined : windowFromHeader(header.windowId);
  const fallback = items.filter((item) => item.kind === "compacted").length;

  return restored ?? initial ?? { number: fallback, id: undefined };
}

/**
 * Codex's reconstruction of the thread from its rollout lines (`reconstruct_rollout`, L226-724) under the
 * header's history mode: the history the next request carries (the newest surviving compaction's replacement and
 * the items after it, the rolled-back turns gone, the prompt's call pairing applied), whether a turn reference
 * stands, the model of the newest surviving baseline, the world baseline, and the context window.
 */
export function reconstructRollout(
  items: readonly ReplayItem[],
  paginated: boolean,
): Reconstruction {
  const checkpoint = inputCheckpoint(items, paginated);
  const replayItems = checkpoint === undefined ? items : items.slice(checkpoint + 1);
  const resume = checkpoint === undefined ? undefined : (items[checkpoint] as CompactedItem).resume;
  const scanned = scan(replayItems, resume);
  // The scan's checkpoint counts from the suffix (L368), so it is moved onto the whole run.
  const offset = checkpoint === undefined ? 0 : checkpoint + 1;
  const historyAt =
    checkpoint ??
    (scanned.historyCheckpoint === undefined ? undefined : scanned.historyCheckpoint + offset);
  const replayed = replayedHistory(items, historyAt);
  const history = replayed.map((entry) => entry.item);
  const window = windowOf(items, checkpoint, scanned);

  return {
    history: withoutOrphanOutputs(withCallOutputs(history)),
    restored: history,
    retainedReasoning: retainedReasoningOf(replayed),
    // L658-668: a legacy compaction without a replacement history would clear it; none is written.
    reference: scanned.reference === "latest",
    // L550-553: the compaction's settings where no surviving baseline had any.
    previousTurnSettings: scanned.previousTurnSettings ?? resume?.previousTurnSettings,
    world: worldOf(scanned.worldReplay.toReversed()),
    windowNumber: window.number,
    windowId: window.id,
  };
}

// The items Codex counts as the model's own (`is_model_generated_item`, `context_manager/history.rs`): an
// assistant message, and every kind ITEM_KINDS puts on the response side (a part, an action, a carried item); an
// output, a declaration, a configuration update, an agent message, or a kind the table has no shape for is not.
function isModelItem(item: JsonObject): boolean {
  if (item.type === "message") return item.role === "assistant";

  return kindOf(item.type)?.side === "response";
}

function textBytes(value: JsonValue | undefined): bigint {
  return typeof value === "string" ? BigInt(Buffer.byteLength(value, "utf8")) : 0n;
}

// A content element's bytes as Codex sees them: a text's own, an image's fixed estimate; an image of `original`
// detail is sized by its pixels and an audio or encrypted element by its duration or length, neither modelled.
function elementBytes(part: JsonValue, where: string): bigint {
  if (!isJsonObject(part)) return 0n;
  if (part.type === "input_text" || part.type === "output_text") return textBytes(part.text);
  if (part.type === "input_image" && part.detail !== "original") return RESIZED_IMAGE_BYTES;

  throw new Error(
    `${where} holds a ${String(part.type)} element after the usage boundary; Codex estimates its tokens by a rule the derivation has no copy of (estimate_item_token_count in context_manager/history.rs), so use --live`,
  );
}

function elementsBytes(parts: JsonValue | undefined, where: string): bigint {
  if (typeof parts === "string") return textBytes(parts);
  if (!Array.isArray(parts)) return 0n;

  return parts.reduce((sum, part) => sum + elementBytes(part, where), 0n);
}

// An agent message's parts (`estimate_response_item_model_visible_bytes`): a text's bytes, and an encrypted part's
// estimate, nine sixteenths of its length rounded up (`estimate_encrypted_function_output_length`).
function agentPartsBytes(parts: JsonValue | undefined): bigint {
  if (!Array.isArray(parts)) return 0n;

  return parts.reduce((sum, part) => {
    if (!isJsonObject(part)) return sum;
    if (part.type === "encrypted_content") {
      return sum + (textBytes(part.encrypted_content) * 9n + 15n) / 16n;
    }

    return sum + textBytes(part.text);
  }, 0n);
}

// The JSON bytes of a payload that is itself the model's arguments (`json_content_bytes`): the compact spelling,
// the written session's, since the writer spells every number as JSON.stringify does and Codex counts the file it
// reads. A rollout Codex wrote itself may spell a number otherwise (`1.0`; its parser keeps the digits as written),
// a spelling the read does not keep, so the count is the written session's alone.
function jsonBytes(value: JsonValue | undefined): bigint {
  return BigInt(Buffer.byteLength(JSON.stringify(value ?? null), "utf8"));
}

// An item's model-visible bytes (`estimate_response_item_model_visible_bytes`) for the kinds after the usage
// boundary: a message's elements; an agent message's author, recipient and elements; an output's body with its
// call id, name and namespace; a declaration's or a tool search output's JSON. A configuration update, a
// compaction trigger or an unestimated kind counts nothing; a model-generated kind sets the boundary instead.
function itemBytes(item: JsonObject, where: string): bigint {
  switch (item.type) {
    case "message":
      return elementsBytes(item.content, where);
    case "agent_message":
      return textBytes(item.author) + textBytes(item.recipient) + agentPartsBytes(item.content);
    case "tool_search_output":
      return jsonBytes(item.tools);
    case "function_call_output":
      return (
        elementsBytes(item.output, where) +
        textBytes(item.call_id) +
        textBytes(item.name) +
        textBytes(item.namespace)
      );
    case "custom_tool_call_output":
      return elementsBytes(item.output, where) + textBytes(item.call_id) + textBytes(item.name);
    case "additional_tools":
      return jsonBytes(item.tools);
    default:
      return 0n;
  }
}

/**
 * What the usage boundary of a resumed thread leaves unreported: Codex sets the boundary after the last
 * model-generated item of the restored history, at its end where none is (`reset_last_usage_boundary`,
 * `is_model_generated_item` in `context_manager/history.rs`), estimates each item past it at its model-visible
 * bytes over four and adds the sum to the count (`estimated_tokens_since_last_usage`, `get_total_token_usage`).
 *
 * The asked text's own estimate counts only while the history has items and no developer message sits past the
 * boundary (`can_compact_for_input` in `session/context_window.rs`), the message belonging to the next prompt.
 *
 * @param history - the resumed history as the derivation renders it, the items Codex restores
 * @throws {Error} an element past the boundary has an estimate the derivation has no rule for
 */
export function unreportedItems(history: readonly JsonObject[]): UnreportedItems {
  const last = history.findLastIndex(isModelItem);
  const boundary = last === -1 ? history.length : last + 1;
  const after = history.slice(boundary);
  const tokens = after.reduce(
    (sum, item, index) =>
      sum + approximateTokens(itemBytes(item, `history item ${boundary + index}`)),
    0n,
  );
  const instruction = after.some((item) => item.type === "message" && item.role === "developer");

  return { tokens, countsPendingInput: history.length > 0 && !instruction };
}
