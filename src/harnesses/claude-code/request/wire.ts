// The wire messages Claude Code sends for a conversation, composed from ATIF steps as the harness normalizes its
// rows for the API, which fenced sessions of 2.1.353 showed: the reminders of a turn bubble up above its user rows,
// adjacent user pieces merge into one message with a newline between touching texts and the tool results first,
// one assistant message per response, and after a compaction the summary with what the boundary preserved spliced
// at its anchor. Where a system-side reminder goes depends on the model the harness runs under (the profile's turn
// body shows which): under the system turns it stands apart and the system turn goes after the user message, its
// pieces bare or each in a reminder; under the reminders layout a turn's reminders of both sides form one list of
// blocks before the row's text, with no newline among them, a stored row's text as its row spells it and a piece
// rendered at request time wrapped, and one after a tool result rides inside that result's content, whatever
// its kind. Under the system turns a rendered row of a kind that quotes a file or a directory (OWN_BLOCK_KINDS)
// never rides inside a result: it is a text block of its own after the results, and a row after it merges as a
// block too, the result no longer being the message's last block. A tool result holding tool references goes with the references the run has and the harness's
// loaded text after the message's results, a reminder after it then a block of its own after the text. A tool result
// the harness's own run left pending under an uncommitted max-turns stop takes the next turn into its message, the
// turn's reminder rows inside the result's content. Each message names the step it renders, and a block another
// step or the derive holds names that step and part. Under the system turns the per-turn control rides on the system message after a
// user message where a turn's effort begins or changes (GAPS `per-turn-control`), placed here so the derive's
// request and the writer's answerable forms carry it alike.

import { constants } from "node:buffer";
import { createHash } from "node:crypto";
import { differenceBy, omit, once, partition } from "es-toolkit";
import { stepIdAt } from "../../../atif/document/model.ts";
import type { Action, Step, TrajectoryWithSteps } from "../../../atif/document/records.ts";
import { compareTimestamps, isTimestamp } from "../../../atif/document/util.ts";
import {
  callsOrigin,
  type Head,
  type Origin,
  type ResultOrders,
} from "../../../request/records.ts";
import { atFoldSeam } from "../../../request/util.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../shared/json.ts";
import {
  type Block,
  COMPACT_SUMMARY_KIND,
  HARNESS_NAME,
  NOTICE_KIND,
  type RenderedRole,
  SYNTHETIC_KIND,
} from "../harness/records.ts";
import type {
  AdmittedCompaction,
  AdmittedPlan,
  AdmittedResponse,
  AdmittedResult,
  AdmittedStep,
  AdmittedTrajectory,
  AdmittedTurn,
} from "../session/admitted.ts";
import type { HashedMessage } from "../store/hash.ts";
import { blocksOfContent, resultBlock } from "../store/parts.ts";
import {
  type ResultPlan,
  recordOf,
  recordOfAction,
  sentNoticeText,
  tailOf,
} from "../store/retained.ts";
import {
  autoModeRulesText,
  notificationReminder,
  opensReminder,
  reminder,
  unwrapped,
} from "./blocks.ts";
import {
  cappedEffort,
  exceedsCap,
  isMaxEffort,
  type RequestSettings,
  refusedBy,
} from "./settings.ts";

const TEXT = "text";
const TOOL_RESULT = "tool_result";
const TOOL_USE = "tool_use";
const SYSTEM_TURN_JOINER = "\n\n";

// The billing header's version suffix: a sha256 over this salt, which the 2.1.353 binary carries, three characters
// of the conversation's first message, and the version, cut to three hex digits (GAPS `billing-suffix`).
const BILLING_SALT = "59cf53e54c78";
const BILLING_CHARS = [4, 7, 20] as const;
const BILLING_PAD = "0";
const BILLING_SUFFIX_LENGTH = 3;
const BILLING_VERSION = /(cc_version=)(\d+\.\d+\.\d+)\.[0-9a-f]+;/;

// The billing header's entrypoint clause, filled from the session's rows (GAPS `launcher-owned`).
const BILLING_ENTRYPOINT = /(cc_entrypoint=)([^;]*);/;

/** The entrypoint word of the user-agent header's first clause (`(external, sdk-cli)`): the rows fill it, and the launcher-owned token (harness.ts) is composed from this source. */
export const AGENT_ENTRYPOINT = /(?<=^[^(]*\([a-z]+, )[^),]*/;

/** The role of the system turn the harness sends under the system-turns layout. */
export const SYSTEM_ROLE = "system";

/** The per-turn control's key on a system message, an object with the turn's `effort`, under the 5-5 strings and fable. */
export const CONTROL_KEY = "output_config";

const CONTROL_ORIGIN: Origin = { from: "injected", kind: "output-config" };

/** The block the system turn names a tool the resume adds with, after its text (GAPS `tool-order`). */
export const TOOL_ADDITION = "tool_addition";
const NO_RESPONSE = "No response requested.";
// An attachment row the harness keeps unrendered in the file and renders when it sends the row's message
// (renderedAtRequest); the queued command below is the other.
const AUTO_MODE_RULES_KIND = "auto_mode_rules";
// The reminder the harness sends once (GAPS `batching-reminder`): its row follows the budget row after a tool
// result's, rendering nothing, and its text went out as the last block of that system turn in the one request made
// right after those results; a later request, a resume included, sends the turn without it.
const BATCHING_REMINDER_KIND = "batching_reminder_sent";
// The note a compaction leaves per file read before it: the one reminder the harness joins to a note before it with
// the seam newline (the after-compaction suite; a session with two such rows before a session_context row).
const FILE_REFERENCE_KIND = "compact_file_reference";
// The kinds that quote a file or a directory, which the system-turn layouts send as a text block of their own after
// a tool result; every other kind measured folds into the result, whatever its stored form, and under the reminders
// layout these fold too (GAPS `result-reminders`).
const OWN_BLOCK_KINDS: ReadonlySet<string> = new Set(["nested_memory", "file", "directory"]);
// The origin kind of the user row the harness stores for a task notification, whose text every request sends
// inside the system-notification reminder; another kind, or no origin, sends the text as stored (GAPS
// `result-reminders`).
const TASK_NOTIFICATION_ORIGIN = "task-notification";

const RESPONSE_ORIGIN: Origin = { from: "injected", kind: "response" };

// The resume's error result for the last response's unanswered calls, and its origin (GAPS `dangling-call`).
const INTERRUPTED_RESULT =
  "[Tool call interrupted: the session ended before this call's result was recorded, so its outcome is unknown. Check whether it took effect before relying on it or running it again.]";
const INTERRUPTED_ORIGIN: Origin = { from: "injected", kind: "interrupted-result" };

// A queued command the harness kept unrendered renders at request time under the heading its nested flag picks: a
// command the harness queued itself, or one the person typed while the model worked (GAPS attachment-meta).
const QUEUED_COMMAND_KIND = "queued_command";
const QUEUED_META_HEADING = "[MESSAGE FROM NON-USER SOURCE - NOT USER INPUT]\n";
const QUEUED_PERSON_HEADING = "The user sent a new message while you were working:\n";
const QUEUED_PERSON_TRAILER =
  "\n\nThis is how Claude Code surfaces messages the user sends mid-turn \u2014 within the running turn, often alongside the next tool result, rather than as a separate conversation turn. Address the message above as you continue this turn.";
// The rows the harness writes around a slash command in the user's voice, each a sequence of wrapped elements and
// nothing else (measured on /compact: the caveat, the command with its message and args, the output); its resume
// never answers them.
const COMMAND_ROWS = [
  rowPattern(["local-command-caveat"]),
  rowPattern(["command-name", "command-message", "command-args"]),
  rowPattern(["local-command-stdout"]),
];
// A tool result holding tool references (ToolSearch's), as the harness sends it (GAPS `tool-reference-result`): a
// reference naming a tool the run lacks goes, a result emptied that way says so in one text, and the loaded text
// follows the message's results, one per result still referencing a tool.
export const TOOL_REFERENCE = "tool_reference";
const TOOL_LOADED = "Tool loaded.";
const REFERENCES_REMOVED = "[Tool references removed - tools no longer available]";
const TOOL_LOADED_ORIGIN: Origin = { from: "injected", kind: "tool-loaded" };
// The row the harness writes when its `-p` run hits its turn limit, and the flag that tells an exit it committed
// from one it did not: under the latter the results before the row never went out, so the resume joins the next
// turn to their message with no response of its own between (GAPS `max-turns-stop`).
const MAX_TURNS_KIND = "max_turns_reached";
const EXIT_COMMITTED = "exitCommitted";

// The key the store writes on a tool_use block (`{type: "direct"}`), which goes out under tool search alone (GAPS `tool-caller`).
const CALLER_KEY = "caller";

// The harness adds these SendMessage input keys after the call and omits them on resume (GAPS `send-message-input`).
const SEND_MESSAGE_TOOL = "SendMessage";
const SEND_MESSAGE_ADDED_KEYS = ["content", "recipient", "recipient_kind", "type"];

// The header the betas ride in, and the one a resume with tool search off leaves out of it (GAPS `request-head`).
const BETA_HEADER = "anthropic-beta";
const ADVANCED_TOOL_USE_BETA = "advanced-tool-use-2025-11-20";

const USER_AGENT_HEADER = "user-agent";

/**
 * Where a system-side reminder goes, as the model the harness runs under decides: `system-turns` sends it bare in a
 * `system` message after the user message; `wrapped-system-turns` sends it there inside a reminder wrapper, as
 * claude-sonnet-5 draws it; `reminders` sends it as a block of the user message, the way the harness announces
 * context to a model it sends no system turns to, wrapped where the harness renders it at request time and as its
 * row spells it where the row stores the rendering.
 */
const LAYOUTS = ["system-turns", "wrapped-system-turns", "reminders"] as const;

/** One of the three layouts; `layoutOf` reads a body's, and every composition is under the one its profile shows. */
export type Layout = (typeof LAYOUTS)[number];

/**
 * The tools the harness has when it composes, which a result's tool references are held to: the names a resume
 * has under the model string and the settings, or `all`, every tool the session's results reference, which its own
 * run had when it wrote its request index.
 */
export type Tools = ReadonlySet<string> | "all";

/** The messages a captured body holds, a bare string content lifted to one text block as the Messages API reads it. */
export function bodyMessages(body: JsonObject): WireMessage[] {
  if (!Array.isArray(body.messages)) return [];

  return body.messages.filter(isJsonObject).map((message) => ({
    role: message.role as WireMessage["role"],
    content:
      typeof message.content === "string"
        ? [{ type: TEXT, text: message.content }]
        : ((message.content ?? []) as Block[]),
  }));
}

/** The layout a captured turn body's messages show: a `system` message among them means the harness sends system turns under that model, and the first one's first text opening as a reminder means it wraps each piece there. */
export function layoutOf(messages: readonly WireMessage[]): Layout {
  const systemTurn = messages.find((message) => message.role === SYSTEM_ROLE);
  if (systemTurn === undefined) return "reminders";
  const first = systemTurn.content[0]?.text;

  return typeof first === "string" && opensReminder(first)
    ? "wrapped-system-turns"
    : "system-turns";
}

/** One message as the Messages API takes it; `role` may be `system` under the beta the harness sends with. */
export interface WireMessage {
  readonly role: "user" | "assistant" | "system";
  readonly content: readonly Block[];
}

/**
 * A wire message with what it renders: its origin, and beside each block the origin that block has of its own,
 * where it is not the message's (a reminder another step holds, a block the derive puts in).
 */
export interface ComposedMessage extends WireMessage {
  readonly origin: Origin;
  readonly blockOrigins: readonly (Origin | undefined)[];

  /** The blocks the harness appended to the message in the one request made right after its rows and sends on no later request (the batching reminder's text); absent where it sent none. */
  readonly sentOnce?: readonly [Block, ...Block[]];

  /** The per-turn control the harness put on the message under `CONTROL_KEY`, where its profile shows one and the turn's effort begins or changes; absent otherwise. */
  readonly control?: JsonValue;
}

/**
 * One reminder the harness attaches to a turn: the fragments it renders, each naming the kind the derive put in,
 * and where the harness puts them: a row of its own on the user or the system side, or `prompt`, a block of the
 * turn's own message (the attribution, the probe's other reminders), which never folds into a pending result.
 */
export interface TurnAttachment {
  readonly side: Exclude<PieceSide, null>;
  readonly blocks: readonly Block[];
  readonly origins: readonly Origin[];
}

/** A text the harness queues as a user row of its own right before the turn's text (a background agent's notification), with the origin that names it. */
export interface QueuedRow {
  readonly text: string;
  readonly origin: Origin;
}

/**
 * What a turn adds to the conversation: the person's text as one more user row, the rows the harness queues right
 * before it, and the reminders it attaches with the turn, in the order it writes their rows; or the harness's
 * compaction prompt with the reminders alone, since a compaction request queues nothing (measured).
 */
export type TurnItems =
  | {
      readonly kind: "user";
      readonly text: string;
      readonly queued: readonly QueuedRow[];
      readonly attachments: readonly TurnAttachment[];
    }
  | {
      readonly kind: "compaction";
      readonly text: string;
      readonly attachments: readonly TurnAttachment[];
    };

/** Where a piece goes: the user or the system side, `prompt` for a block of the turn's own message, `null` for one the harness does not send. */
type PieceSide = RenderedRole | "prompt";

/** A place in the history where one process from the first step wrote rows of its own: a person's turn, or the results of a response. */
export interface HistoryPlace {
  readonly index: number;
  readonly at: "turn" | "results";
}

/**
 * How the steps the harness never wrote compose: `rows`, as the written session's rows will stand (the writer's
 * order, nothing added); `process`, as one process from the first step wrote them: `rowsAt` gives the rows it
 * added at each place, `returned` a response's block as the API returned it (the fields the process stored and
 * replays), `result` a tool's result block as the process's own row spells it, and a response's parallel results
 * go in completion order, each answered call's `end_time`, where every one carries it (the writer's order otherwise).
 */
export type HistoryComposition =
  | { readonly kind: "rows" }
  | {
      readonly kind: "process";
      rowsAt(place: HistoryPlace): readonly TurnAttachment[];
      returned(block: Block): Block;
      result(block: Block, tool: string): Block;
    };

const ROWS: HistoryComposition = { kind: "rows" };

/** What every piece of the conversation carries, in chain order: a row's message, an attachment, or a response. */
interface ItemFields {
  /** An attachment's side, `prompt` for a block of the turn's own message, `null` for one the harness did not send. */
  readonly side: PieceSide;
  readonly blocks: readonly Block[];

  /** What the piece renders, the message's origin where the piece owns the message it ends up in. */
  readonly origin: Origin;

  /** The origin each block carries of its own, where it is not the piece's. */
  readonly blockOrigins: readonly (Origin | undefined)[];

  /** Whether the piece is a row of the conversation, which names a merged message; a reminder never does. */
  readonly owner: boolean;
  readonly rows: readonly string[];

  /** A user row the harness would answer on resume: a person's prompt or a tool result, never the harness's own text. */
  readonly awaited: boolean;

  /** A user row the harness marked meta (its own text, a step from elsewhere), never the conversation's first message. */
  readonly meta: boolean;

  /** A response that made a call, answered or not, which a compaction's request counts its rounds by. */
  readonly called: boolean;

  /** A turn read from the blocks after a result row's results, which a boundary keeps or leaves behind with the result. */
  readonly tail: boolean;

  /** An uncommitted max-turns stop row, under which the results before it never went out. */
  readonly stop: boolean;
}

/** A row's message, which the harness normalizes into the messages: a user row, or the results answering a response's calls. */
interface MessageItem extends ItemFields {
  readonly kind: "user";
}

/** The results answering a response's calls, as one user message. */
interface ResultsItem extends ItemFields {
  readonly kind: "results";

  /** The rows among them holding a background launch's result, which keep a compaction's whole history while a boundary keeps them (GAPS `compaction-tail`). */
  readonly launches: readonly string[];
}

/** A response, with what only a response carries. */
interface ResponseItem extends ItemFields {
  readonly kind: "assistant";

  /** The calls it made that no result row answers, which a resume answers while the response is the conversation's last (answeredAtEnd). */
  readonly unanswered: readonly string[];
}

/**
 * How an attachment's text joins the user message before it, by its row's kind: a row of OWN_BLOCK_KINDS is a
 * block of its own under the system-turn layouts, never inside a result (`block`; the reminders layout folds it as
 * any other); any other folds into a tool result it joins, else merges as a block (`fold`), and a compaction's
 * file-reference note does the same while taking the seam newline from a note before it (`note`).
 */
type Joining = "note" | "block" | "fold";

/** An attachment on its row's side, with what only an attachment can be. */
interface AttachmentItem extends ItemFields {
  readonly kind: "attachment";

  /** How the piece's text joins the message before it, by its row's kind. */
  readonly joining: Joining;

  /** Whether the blocks are the row's stored rendering, which the reminders layout sends as the row spells it; false for a row rendered at request time and for the derive's own pieces, which it wraps. */
  readonly replayed: boolean;

  /** A piece the harness sent in the one request made right after its row and sends on no later request: the batching reminder's text. */
  readonly sentOnce: boolean;
}

/** One piece of the conversation in chain order. */
type Item = MessageItem | ResultsItem | ResponseItem | AttachmentItem;

/** One message as the harness normalized it, with the rows behind it. */
interface Composed {
  readonly message: ComposedMessage;
  readonly rows: ReadonlySet<string>;
  readonly owner: boolean;

  /** How many of the message's leading blocks are reminder rows' texts, which the harness folds into a tool result they join; a row's message, the turn's, a block of the turn's own, and a reminder carrying more than text never fold. */
  readonly folds: number;

  /** Whether the seam newline a text put on the last of those blocks is there, which a fold takes back with them. */
  readonly seamedPrefix: boolean;

  /** Whether the message opens with a piece that takes the seam newline from a text before it: a row's text or the turn's, never a reminder. */
  readonly seamed: boolean;

  /** Whether the message ends in a file-reference note, which the next note takes the seam newline from. */
  readonly tailReference: boolean;
}

// Attachments bubble up to just after the previous response or tool-result message, in their own order; the ones
// above the first such message go to the top.
function reordered(items: readonly Item[]): Item[] {
  const result: Item[] = [];
  const pending: Item[] = [];
  for (let at = items.length - 1; at >= 0; at -= 1) {
    const item = items[at] as Item;
    if (item.kind === "attachment") {
      pending.push(item);
      continue;
    }

    if (item.kind !== "user" && pending.length > 0) {
      result.push(...pending);
      pending.length = 0;
    }
    result.push(item);
  }
  result.push(...pending);

  return result.reverse();
}

/** A block with the origin it carries of its own, kept together while the content is reordered. */
interface Originated {
  readonly block: Block;
  readonly origin: Origin | undefined;
}

function originated(message: ComposedMessage): Originated[] {
  return message.content.map((block, at) => ({ block, origin: message.blockOrigins[at] }));
}

// The call a block names: a call its own id, a result the call's; nothing for any other block.
function callIdOf(block: Block): string | undefined {
  if (block.type === TOOL_USE) return String(block.id);

  return block.type === TOOL_RESULT ? String(block.tool_use_id) : undefined;
}

// The ids the calls and results among `blocks` name, in order.
function callIdsOf(blocks: readonly Block[]): string[] {
  return blocks.flatMap((block) => callIdOf(block) ?? []);
}

// What a message of `blocks` renders of step `step`: the one call or result it is, else the step.
function responseOrigin(step: number, blocks: readonly Block[]): Origin {
  const calls = callIdsOf(blocks);

  return callsOrigin(step, calls, blocks.length - calls.length);
}

// A merged message keeps the owning row's origin; a call's or a result's own names the message only while the
// message is that block alone, so a prompt joining a result's message moves it to the step's.
function mergedOrigin(origin: Origin, blocks: readonly Block[]): Origin {
  return origin.from === "action" ? responseOrigin(origin.step, blocks) : origin;
}

// Whether two user contents meet text to text, where the seam newline goes on the earlier side.
function meetAsText(a: readonly Originated[], b: readonly Originated[]): boolean {
  const last = a.at(-1);

  return (
    last?.block.type === TEXT && b[0]?.block.type === TEXT && typeof last.block.text === "string"
  );
}

// Two user contents joined with the seam newline on the earlier side, so neither's opening changes.
function joinedAtSeam(a: readonly Originated[], b: readonly Originated[]): Originated[] {
  const last = a.at(-1);
  if (last === undefined) return [...b];

  return [
    ...a.slice(0, -1),
    { ...last, block: { ...last.block, text: `${last.block.text}\n` } },
    ...b,
  ];
}

// Tool results go first in a user message, as the API wants them right after their calls.
function hoisted(blocks: readonly Originated[]): Originated[] {
  return partition(blocks, (entry) => entry.block.type === TOOL_RESULT).flat();
}

// A response's tool_use blocks go after its other blocks, each group in block order, as the harness renders a
// stored response on resume, from one row or one per row (GAPS response-block-order); the file keeps block order.
function callsLast(blocks: readonly Block[]): Block[] {
  return partition(blocks, (block) => block.type !== TOOL_USE).flat();
}

function asModelCalled(block: Block): Block {
  if (block.type !== TOOL_USE || block.name !== SEND_MESSAGE_TOOL || !isJsonObject(block.input)) {
    return block;
  }

  return { ...block, input: omit(block.input, SEND_MESSAGE_ADDED_KEYS) };
}

function withoutCaller(block: Block): Block {
  const { [CALLER_KEY]: _caller, ...rest } = block;

  return rest;
}

/** The composed messages with no `caller` on any tool_use block: what the harness sends with tool search off, whatever the store wrote (every block under fable and sonnet-5-5, GAPS `tool-caller`); every other key of a block stands. */
export function withoutCallers(messages: readonly ComposedMessage[]): ComposedMessage[] {
  return messages.map((message) => {
    if (message.role !== "assistant") return message;

    return {
      ...message,
      content: message.content.map((block) =>
        block.type === TOOL_USE ? withoutCaller(block) : block,
      ),
    };
  });
}

/** The head's betas without the advanced-tool-use beta, which a resume with tool search off leaves out (fable and sonnet-5-5, GAPS `request-head`); a head without the header is sent as measured. */
export function withoutAdvancedToolUse(headers: Head["headers"]): Head["headers"] {
  const betas = headers[BETA_HEADER];
  if (betas === undefined) return headers;

  const kept = betas.split(",").filter((beta) => beta !== ADVANCED_TOOL_USE_BETA);

  return { ...headers, [BETA_HEADER]: kept.join(",") };
}

/**
 * The head's user-agent with the entrypoint word of its first clause replaced by `entrypoint`, the session's rows'
 * word, as the billing header's clause and the user_id member name it (GAPS `launcher-owned`), the rest of the header
 * as measured; a head without the header, or one whose first clause carries no such word, is sent as measured.
 */
export function withAgentEntrypoint(headers: Head["headers"], entrypoint: string): Head["headers"] {
  const agent = headers[USER_AGENT_HEADER];
  if (agent === undefined) return headers;

  const named = agent.replace(AGENT_ENTRYPOINT, () => entrypoint);

  return { ...headers, [USER_AGENT_HEADER]: named };
}

// A reminder row's piece of texts alone, which the harness folds into a tool result it joins; a block of the turn's
// own message, a row of a kind that stands as its own block, and a reminder carrying an image, merge as blocks (the
// last unmeasured, kept as before).
function isFoldable(item: Item): boolean {
  return (
    item.kind === "attachment" &&
    item.side !== "prompt" &&
    item.joining !== "block" &&
    item.blocks.every((block) => block.type === TEXT && typeof block.text === "string")
  );
}

// The message `b` merged onto `a`, as the harness merges two adjacent user messages: the first row of the two
// names the message, the other's blocks name their own origin, the tool results go first, and with `seam` a
// newline joins two texts where they touch. The harness adds that newline only where a row's text, or the turn's,
// meets what stands before it (a turn's reminders form one list with none among them), so the caller says whether
// `b` opens with such a piece (measured on a session carrying two user-side reminders before its prompt).
function mergedUser(a: Composed, b: Composed, seam: boolean): Composed {
  const named = a.owner ? a : b;
  const blocksOf = (item: Composed): Originated[] =>
    originated(item.message).map((entry) =>
      item === named ? entry : { ...entry, origin: entry.origin ?? item.message.origin },
    );
  const seamed = seam && meetAsText(blocksOf(a), blocksOf(b));
  const met = seamed ? joinedAtSeam(blocksOf(a), blocksOf(b)) : [...blocksOf(a), ...blocksOf(b)];
  const blocks = hoisted(met);
  const content = blocks.map((entry) => entry.block);
  // The foldable prefix grows while `a` is reminder rows alone; a seam put on its last block then is the fold's to
  // take back, one `b` carries stays `b`'s.
  const whole = a.folds === a.message.content.length;
  let seamedPrefix = a.seamedPrefix;
  if (whole) seamedPrefix = b.folds === 0 ? seamed : b.seamedPrefix;

  return {
    message: {
      role: "user",
      content,
      origin: mergedOrigin(named.message.origin, content),
      blockOrigins: blocks.map((entry) => entry.origin),
    },
    rows: new Set([...a.rows, ...b.rows]),
    owner: a.owner || b.owner,
    folds: whole ? a.folds + b.folds : a.folds,
    seamedPrefix,
    seamed: a.seamed,
    tailReference: b.tailReference,
  };
}

// A sent-once piece composes to no content, since no later request carries it, its blocks held for the one that did.
function composedOf(item: Item, role: WireMessage["role"]): Composed {
  const [first, ...rest] = item.blocks;
  const message: ComposedMessage =
    item.kind === "attachment" && item.sentOnce && first !== undefined
      ? { role, content: [], origin: item.origin, blockOrigins: [], sentOnce: [first, ...rest] }
      : { role, content: item.blocks, origin: item.origin, blockOrigins: item.blockOrigins };

  return {
    message,
    rows: new Set(item.rows),
    owner: item.owner,
    folds: isFoldable(item) ? item.blocks.length : 0,
    seamedPrefix: false,
    seamed: item.kind !== "attachment",
    tailReference: item.kind === "attachment" && item.joining === "note",
  };
}

function roleOf(item: Item): WireMessage["role"] {
  if (item.kind === "assistant") return "assistant";

  return item.side === "system" ? "system" : "user";
}

// The pieces the harness sends as one text, joined: pieces that sum past the runtime's string limit are refused by
// name, since no one string can carry what the harness, on another engine, sends as one.
function joined(pieces: readonly string[]): string {
  try {
    return pieces.join(SYSTEM_TURN_JOINER);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;

    throw new Error(
      `${HARNESS_NAME} cannot compose a message: the ${pieces.length} pieces of one text sum past the 0x${constants.MAX_STRING_LENGTH.toString(16)} characters the runtime holds in one string (${error.message})`,
    );
  }
}

// A system-side block rendered at request time, as the reminders layout sends it: wrapped, whether the derive put
// it in bare or wrapped.
function wrappedBlock(block: Block): Block {
  return typeof block.text === "string"
    ? { ...block, text: reminder(unwrapped(block.text)) }
    : block;
}

// The piece's leading reminder texts, spelled as the layout sends them, folded into the tool result it joins, as the
// harness sends a budget reminder under the reminders layout and a turn's rows joining a pending result under either
// (GAPS `max-turns-stop`): each after a blank line at the end of the last result's content, the content's whitespace at
// both ends gone (a `cat -n` result's leading spaces went with the fold, the other results' stayed); a result with
// block content takes a text block. What follows them (the turn's own blocks) merges after the result as blocks,
// where no text precedes it to take a seam newline.
function foldedIntoResult(last: Composed, piece: Composed): Composed {
  const blocks = originated(last.message);
  const result = blocks.at(-1);
  if (result === undefined) return last;
  const texts = piece.message.content
    .slice(0, piece.folds)
    .flatMap((block) => (typeof block.text === "string" ? [block.text] : []));
  // The seam newline the turn's text put on the last reminder before it goes with the fold: the text then follows
  // the result, which takes none (measured under fable with the notice alone before the text).
  const seam = texts.at(-1);
  if (piece.seamedPrefix && seam !== undefined) texts[texts.length - 1] = seam.slice(0, -1);
  const text = joined(texts);
  const content = result.block.content;
  const folded: Block =
    typeof content === "string"
      ? { ...result.block, content: joined([atFoldSeam(content), text]) }
      : {
          ...result.block,
          content: [...((content ?? []) as Block[]), { type: TEXT, text }] as unknown as JsonValue,
        };
  const kept = [...blocks.slice(0, -1), { ...result, block: folded }];
  const whole: Composed = {
    ...last,
    message: {
      ...last.message,
      content: kept.map((entry) => entry.block),
      blockOrigins: kept.map((entry) => entry.origin),
    },
    rows: new Set([...last.rows, ...piece.rows]),
  };
  if (piece.folds === piece.message.content.length) return whole;

  const rest: Composed = {
    ...piece,
    message: {
      ...piece.message,
      content: piece.message.content.slice(piece.folds),
      blockOrigins: piece.message.blockOrigins.slice(piece.folds),
    },
    folds: 0,
    seamedPrefix: false,
  };

  return mergedUser(whole, rest, false);
}

// A user piece joined to the user message before it: one opening with reminder rows onto a message ending in a
// tool result puts them inside that result's content; anything else merges as blocks, with the seam newline where
// `seam`.
function joinedUser(last: Composed, piece: Composed, seam: boolean): Composed {
  if (piece.folds > 0 && last.message.content.at(-1)?.type === TOOL_RESULT) {
    return foldedIntoResult(last, piece);
  }

  return mergedUser(last, piece, seam);
}

// A piece as the reminders layout sends it (fenced resumes under opus-4-7 and haiku-4-5, GAPS `result-reminders`):
// a row of OWN_BLOCK_KINDS folds into a result it follows like any other kind; a stored system-side row's text goes
// as its row spells it, bare or wrapped; a system-side piece rendered at request time, the derive's own or a row's,
// wrapped; anything else as it is.
function asReminderPiece(item: Item): Item {
  if (item.kind !== "attachment") return item;
  const joining: Joining = item.joining === "block" ? "fold" : item.joining;
  if (item.side !== "system" || item.replayed) return { ...item, joining };

  return { ...item, joining, blocks: item.blocks.map(wrappedBlock) };
}

// The walk under the reminders layout: every piece but a response joins the user message before it (a reminder of
// either side as blocks with no newline, after a tool result inside that result, after a result's loaded text a
// block of its own, the budget under sonnet-4-5; a row's text with the newline at the seam), and a response stands
// on its own.
// A sent-once piece joins nothing: no string under this layout drew one (GAPS `batching-reminder`), so where it
// would have gone is unmeasured.
function walkedAsReminders(items: readonly Item[]): Composed[] {
  const out: Composed[] = [];
  for (const item of items) {
    if (sendsNothing(item) || (item.kind === "attachment" && item.sentOnce)) continue;

    const piece = asReminderPiece(item);
    const last = out.at(-1);
    if (piece.kind === "assistant" || last?.message.role !== "user") {
      out.push(composedOf(piece, piece.kind === "assistant" ? "assistant" : "user"));
      continue;
    }

    out[out.length - 1] = joinedUser(last, composedOf(piece, "user"), piece.kind !== "attachment");
  }

  return out;
}

// A block the system turn carries: a text, or a tool addition (measured with the texts before it).
function systemTurnCarries(block: Block): boolean {
  return typeof block.text === "string" || block.type === TOOL_ADDITION;
}

// A system-side piece reaches the model as text or as a tool addition, so one with neither (an image) claims
// nothing of the turn.
function sendsNothing(item: Item): boolean {
  if (item.kind === "assistant" || item.kind === "results") return item.blocks.length === 0;
  if (item.kind !== "attachment") return false;
  if (item.side === null) return true;

  return item.side === "system" && !item.blocks.some(systemTurnCarries);
}

// The walk the harness makes over the reordered pieces: a user piece joins the user message right before it, with
// the seam newline unless the piece is a reminder (a file-reference note after another takes it), an attachment the
// harness sends system-side stands between two user pieces, a response stands on its own.
function walked(items: readonly Item[]): Composed[] {
  const out: Composed[] = [];
  for (const item of items) {
    if (sendsNothing(item)) continue;

    const role = roleOf(item);
    const last = out.at(-1);
    if (role === "user" && last?.message.role === "user") {
      const seam = item.kind !== "attachment" || (item.joining === "note" && last.tailReference);
      out[out.length - 1] = joinedUser(last, composedOf(item, role), seam);
      continue;
    }

    out.push(composedOf(item, role));
  }

  return out;
}

// What the walk leaves as a run of user and system messages goes to the model as one user message, the pieces
// concatenated with the seam newline where a message opening with a row's or the turn's text joins, and one system
// turn after it, its pieces bare or each in a reminder as the layout says, which names the first piece that gave it
// a text: the texts joined as one block, the tool additions after it with their own origins, as the harness sends
// them (`systemTurnCarries`). The turn's sent-once blocks ride beside its content, as the request right after their
// rows appended them to the joined text; sent-once pieces with no text beside them compose nothing, a system turn
// of theirs alone being unmeasured.
function collapsed(walk: readonly Composed[], wrapped: boolean): Composed[] {
  const out: Composed[] = [];
  let users: Composed[] = [];
  let systems: Composed[] = [];
  const close = (): void => {
    const [firstUser, ...otherUsers] = users;
    if (firstUser !== undefined) {
      out.push(otherUsers.reduce((whole, item) => joinedUser(whole, item, item.seamed), firstUser));
    }
    const replayed = systems.filter((item) => item.message.content.length > 0);
    const [firstSystem] = replayed;
    if (firstSystem !== undefined) {
      const carried = replayed
        .flatMap((item) => originated(item.message))
        .filter(({ block }) => systemTurnCarries(block));
      const texts = carried
        .flatMap(({ block }) => (typeof block.text === "string" ? [unwrapped(block.text)] : []))
        .map((piece) => (wrapped ? reminder(piece) : piece));
      const additions = carried.filter(({ block }) => block.type === TOOL_ADDITION);
      const texted = texts.length === 0 ? [] : [{ type: TEXT, text: joined(texts) }];
      const [firstOnce, ...restOnce] = systems.flatMap((item) => item.message.sentOnce ?? []);
      out.push({
        message: {
          role: "system",
          content: [...texted, ...additions.map(({ block }) => block)],
          origin: firstSystem.message.origin,
          blockOrigins: [...texted.map(() => undefined), ...additions.map(({ origin }) => origin)],
          ...(firstOnce === undefined ? {} : { sentOnce: [firstOnce, ...restOnce] as const }),
        },
        rows: new Set(systems.flatMap((item) => [...item.rows])),
        owner: true,
        folds: 0,
        seamedPrefix: false,
        seamed: false,
        tailReference: false,
      });
    }
    users = [];
    systems = [];
  };
  for (const item of walk) {
    if (item.message.role === "assistant") {
      close();
      out.push(item);
    } else if (item.message.role === "user") users.push(item);
    else systems.push(item);
  }
  close();

  return out;
}

// A call no result follows in the conversation as it stands (the result never came before a later response; a
// compaction kept the response and not its results) goes without its block, as the harness strips one before the
// API sees it (the with-image member, whose image output the writer drops; the first result row dropped mid-file),
// and a result whose call is gone the same way; a piece left with no block sends nothing, which is unmeasured. The
// last response's calls are answered before this (answeredAtEnd).
function paired(items: readonly Item[]): Item[] {
  // The calls the item beside a response or a results piece answers or makes, so each side keeps its pairs alone.
  const pairsOf = (item: Item, beside: Item | undefined): ReadonlySet<string> => {
    const wanted = item.kind === "assistant" ? "results" : "assistant";

    return new Set(beside?.kind === wanted ? callIdsOf(beside.blocks) : []);
  };

  return items.map((item, at) => {
    if (item.kind !== "assistant" && item.kind !== "results") return item;

    const paired = pairsOf(item, items[item.kind === "assistant" ? at + 1 : at - 1]);
    const kept = item.blocks.flatMap((block, part) => {
      const call = callIdOf(block);

      return call === undefined || paired.has(call)
        ? [{ block, origin: item.blockOrigins[part] }]
        : [];
    });
    if (kept.length === item.blocks.length) return item;

    const blocks = kept.map((entry) => entry.block);

    return {
      ...item,
      blocks,
      blockOrigins: kept.map((entry) => entry.origin),
      origin: "step" in item.origin ? responseOrigin(item.origin.step, blocks) : item.origin,
    };
  });
}

// The results answering a response's calls as one user message: the response's own rows (`launches` the ones
// holding a background launch's result), or the harness's on resume.
function resultsItem(
  blocks: readonly Block[],
  origin: Origin,
  rows: readonly string[],
  launches: readonly string[],
): ResultsItem {
  return {
    kind: "results",
    side: null,
    blocks,
    origin,
    blockOrigins: blocks.map(() => undefined),
    owner: true,
    rows,
    awaited: true,
    meta: false,
    called: false,
    launches,
    tail: false,
    stop: false,
  };
}

// The pieces with the calls the conversation's last response left without a result row answered by the harness's
// own error result right after it, which the turn then finds awaiting a response (GAPS `dangling-call`).
//
// The whole conversation is judged before a compaction leaves out the response after the last results: a call that
// response left behind is stripped, as the with-image member's compaction measured. An uncommitted stop row after
// the call is unmeasured, so the call stays stripped as before.
function answeredAtEnd(items: readonly Item[]): Item[] {
  const at = items.findLastIndex((item) => item.kind !== "attachment");
  const last = items[at];
  const calls = last?.kind === "assistant" ? last.unanswered : [];
  if (calls.length === 0 || items.slice(at + 1).some((item) => item.stop)) return [...items];

  const results: Block[] = calls.map((id) => ({
    type: TOOL_RESULT,
    content: INTERRUPTED_RESULT,
    is_error: true,
    tool_use_id: id,
  }));

  return items.toSpliced(at + 1, 0, resultsItem(results, INTERRUPTED_ORIGIN, [], []));
}

function isReference(part: unknown): part is JsonObject {
  return isJsonObject(part) && part.type === TOOL_REFERENCE;
}

/** A result block as the harness sends it, and whether a tool reference still stands in it. */
interface LoadedResult {
  readonly block: Block;
  readonly loaded: boolean;
}

// A result's block with the references naming a tool the run lacks gone (measured: an unknown name, and a tool
// another string lists); the removal text stands in for a content left with no block at all, a text beside the
// references keeping the content as it is.
function loadedResult(block: Block, tools: Tools): LoadedResult {
  const { content } = block;
  if (!Array.isArray(content)) return { block, loaded: false };

  const kept = content.filter(
    (part) =>
      !isReference(part) ||
      tools === "all" ||
      (typeof part.tool_name === "string" && tools.has(part.tool_name)),
  );
  const loaded = kept.some(isReference);
  if (kept.length === content.length) return { block, loaded };

  const replaced = kept.length === 0 ? [{ type: TEXT, text: REFERENCES_REMOVED }] : kept;

  return { block: { ...block, content: replaced }, loaded };
}

// A results piece as the harness sends it: each result's references resolved against the run's tools, and the
// loaded text after the results, one per result still referencing a tool (two searches in one batch drew two,
// after both results; a batch with a Read drew the text last). The pairing comes first, so a result it dropped
// draws no text.
function withLoadedReferences(items: readonly Item[], tools: Tools): Item[] {
  return items.map((item) => {
    if (item.kind !== "results") return item;

    const results = item.blocks.map((block) => loadedResult(block, tools));
    const loaded = results.filter((result) => result.loaded);
    const unchanged = results.every((result, at) => result.block === item.blocks[at]);
    if (loaded.length === 0 && unchanged) return item;

    const blocks = [
      ...results.map((result) => result.block),
      ...loaded.map((): Block => ({ type: TEXT, text: TOOL_LOADED })),
    ];

    return {
      ...item,
      blocks,
      blockOrigins: [...item.blockOrigins, ...loaded.map(() => TOOL_LOADED_ORIGIN)],
      origin: "step" in item.origin ? responseOrigin(item.origin.step, blocks) : item.origin,
    };
  });
}

function compose(items: readonly Item[], layout: Layout, tools: Tools): Composed[] {
  const ordered = reordered(withLoadedReferences(paired(items), tools));
  if (layout === "reminders") return walkedAsReminders(ordered);

  return collapsed(walked(ordered), layout === "wrapped-system-turns");
}

// The conversation's first message as the harness reads it for the billing header: the first user row it did not
// mark meta (the summary after a compaction, the turn's own text on an empty history), by its first text.
function firstTextOf(items: readonly Item[]): string {
  const first = items.find((item) => item.kind === "user" && !item.meta);
  const text = first?.blocks.find((block) => block.type === TEXT && typeof block.text === "string");

  return typeof text?.text === "string" ? text.text : "";
}

// One row's whole text: each element's tag around text that never closes it early, whitespace between the
// elements, and nothing after the last.
// saxes and fast-xml-parser's validator both refuse a bare `&` or `<` in the text (`<command-args>a && b</command-args>`),
// where a row carries the arguments as typed.
function rowPattern(elements: readonly string[]): RegExp {
  const wrapped = elements.map((tag) => `<${tag}>(?:(?!</${tag}>)[\\s\\S])*</${tag}>`);

  return new RegExp(`^${wrapped.join("\\s*")}\\s*$`);
}

/** A turn of the person's: a user step whose parts are not all command rows of the harness's own, whatever it opens with, one with no text or an image among them. */
export function isPersonsTurn(step: Step): boolean {
  const parts = step.content ?? [];
  const commandRows =
    parts.length > 0 &&
    parts.every(
      (part) => part.type === "text" && COMMAND_ROWS.some((pattern) => pattern.test(part.text)),
    );

  return step.source === "user" && !commandRows;
}

// The response the harness's resume gives a user turn it finds unanswered, before the turn that follows.
function syntheticResponse(): WireMessage {
  return { role: "assistant", content: [{ type: TEXT, text: NO_RESPONSE }] };
}

/** The attachment the step's retained row carries, where that row is an attachment row. */
export function attachmentOf(step: Step): JsonObject | undefined {
  const row = recordOf(step)?.entries[0]?.row;

  return row?.type === "attachment" && isJsonObject(row.attachment) ? row.attachment : undefined;
}

function attachmentKindOf(step: Step): unknown {
  return attachmentOf(step)?.type;
}

// How a row's text joins the message before it, by the row's kind (Joining).
function joiningOf(kind: unknown): Joining {
  if (kind === FILE_REFERENCE_KIND) return "note";

  return typeof kind === "string" && OWN_BLOCK_KINDS.has(kind) ? "block" : "fold";
}

// Whether `step` is the user row the harness stores for a task notification: a person's step over a row whose
// origin kind names it (TASK_NOTIFICATION_ORIGIN), whose one text every request frames in the system-notification
// reminder. A meta row with that origin is the harness's own text, sent as stored.
function isTaskNotification(step: Step): boolean {
  const row = recordOf(step)?.entries[0]?.row;

  return (
    step.source === "user" &&
    isJsonObject(row?.origin) &&
    row.origin.kind === TASK_NOTIFICATION_ORIGIN
  );
}

// The blocks a user row sends: a task notification's one text inside the system-notification reminder, measured
// under fable-5-1, opus-4-7, haiku-4-5 and sonnet-5 alike; any other row's as given.
function userBlocksOf(turn: AdmittedTurn): Block[] {
  const blocks = blocksOfContent(turn.content);
  if (!isTaskNotification(turn.step)) return blocks;

  const [only, ...rest] = blocks;
  if (
    only === undefined ||
    rest.length > 0 ||
    only.type !== TEXT ||
    typeof only.text !== "string"
  ) {
    return blocks;
  }

  return [{ ...only, text: notificationReminder(only.text) }];
}

// The harness's stop row with its exit not committed, measured in the fence at 2.1.353 under fable, sonnet-5-5,
// and sonnet-4-5: the results before it never went out, and the resume joins the next turn to their message; with
// the exit committed the row changes nothing, and the results draw the harness's own response.
function isUncommittedStop(step: Step): boolean {
  const attachment = attachmentOf(step);

  return attachment?.type === MAX_TURNS_KIND && attachment[EXIT_COMMITTED] === false;
}

/** What a row the harness renders at request time sends: its blocks, on the side they go, and whether it sent them once. */
interface RenderedAtRequest {
  readonly side: Exclude<RenderedRole, null>;
  readonly blocks: readonly Block[];
  readonly sentOnce: boolean;
}

// The blocks of a row the harness keeps unrendered in the file and renders when it sends the row's message, on the
// side it sends them: the auto-mode rules, from the row's own text under their heading, on the user's side; a
// queued command's prompt under the heading its nested flag picks, on the system side in its row's order among the
// turn's pieces (fenced resumes of planted rows under claude-fable-5-1, GAPS attachment-meta); the batching
// reminder's text, system-side, bare, sent once; none for any other row.
function renderedAtRequest(step: Step): RenderedAtRequest | undefined {
  const attachment = attachmentOf(step);
  if (attachment?.type === AUTO_MODE_RULES_KIND && typeof attachment.text === "string") {
    return {
      side: "user",
      blocks: [{ type: TEXT, text: autoModeRulesText(attachment.text) }],
      sentOnce: false,
    };
  }
  if (attachment?.type === QUEUED_COMMAND_KIND && typeof attachment.prompt === "string") {
    const text =
      attachment.isMeta === true
        ? `${QUEUED_META_HEADING}${attachment.prompt}`
        : `${QUEUED_PERSON_HEADING}${attachment.prompt}${QUEUED_PERSON_TRAILER}`;

    return { side: "system", blocks: [{ type: TEXT, text }], sentOnce: false };
  }
  if (attachment?.type === BATCHING_REMINDER_KIND && typeof attachment.text === "string") {
    return { side: "system", blocks: [{ type: TEXT, text: attachment.text }], sentOnce: true };
  }

  return undefined;
}

/**
 * Whether a system step carries content of its own: a rendered attachment row's parts, which go out as its row
 * says; none on a row the harness kept unrendered, which `renderedAtRequest` renders where it renders the kind, and
 * which the derive's note rule reads as announcing nothing.
 */
export function hasOwnContent(step: Step): boolean {
  return (step.content?.length ?? 0) > 0;
}

/** The effort the written rows of each step record, one entry per step in trajectory order, the last row's where several; none for a step that writes no response row, read off the rows as the writer plans them (session/write.ts). */
export type StepEfforts = readonly (string | undefined)[];

/** What places the per-turn control on the composed messages: the profile's control object, each step's stored effort, and the effort of a turn whose rows carry none (the session's own, else the profile's). */
export interface TurnControls {
  readonly control: JsonObject;
  readonly efforts: StepEfforts;
  readonly fallback: JsonValue | undefined;
}

/** The per-turn control as a captured turn body shows it on its own second message, where that one is a system message carrying the key as an object (`effort` inside, measured); none otherwise, and then nothing places one. */
export function turnControlOf(body: JsonObject): JsonObject | undefined {
  const second = Array.isArray(body.messages) ? body.messages[1] : undefined;
  const control =
    isJsonObject(second) && second.role === SYSTEM_ROLE ? second[CONTROL_KEY] : undefined;

  return isJsonObject(control) ? control : undefined;
}

// A response's stored effort, off the rows the step the message renders would be written with: the fields the
// harness reads a turn's effort back from (hand-authored sessions at xhigh under the fence's high drew it at the
// first system message, rows at high with no `perTurnEffort` drew high under sonnet-5-5's medium; a session with
// the field only on the request index drew nothing); none for a response the derive puts in or rows recording none.
function storedEffort(
  trajectory: TrajectoryWithSteps,
  origin: Origin,
  efforts: StepEfforts,
): string | undefined {
  if (!("step" in origin)) return undefined;

  return efforts[origin.step - stepIdAt(trajectory, 0)];
}

// The effort of the turn the user message at `at` opens: its response's stored one, where a stored response is the
// next message past a system message, else the fallback: the session's own setting (the new turn's, and a turn
// whose rows carry none), the profile's where the session has none.
function turnEffortAt(
  messages: readonly ComposedMessage[],
  at: number,
  trajectory: TrajectoryWithSteps,
  controls: TurnControls,
): JsonValue | undefined {
  let next = at + 1;
  while (messages[next]?.role === SYSTEM_ROLE) next += 1;
  const response = messages[next];
  const stored =
    response?.role === "assistant"
      ? storedEffort(trajectory, response.origin, controls.efforts)
      : undefined;

  return stored ?? controls.fallback;
}

function controlMessage(control: JsonObject): ComposedMessage {
  return { role: SYSTEM_ROLE, content: [], control, origin: CONTROL_ORIGIN, blockOrigins: [] };
}

// The harness puts the control, the profile's with the turn's effort, on the system message right after the first
// message and after any later user message whose turn's effort differs from the turn's before; where none follows
// (a history verbatim wrote, the summary after the harness's own compaction, a prompt a response follows at once) a
// system message with no content stands there to carry it, which neither body the profile keeps shows and every
// live check did. The derive marks its cache breakpoint on a message with blocks, so the inserted one never carries it.
function withTurnControls(
  messages: readonly ComposedMessage[],
  controls: TurnControls | undefined,
  trajectory: TrajectoryWithSteps,
): ComposedMessage[] {
  if (controls === undefined) return [...messages];

  const sent: ComposedMessage[] = [];
  let placed = false;
  let previous: JsonValue | undefined;
  let pending: JsonObject | undefined;
  for (const [at, message] of messages.entries()) {
    if (pending !== undefined && message.role === SYSTEM_ROLE) {
      sent.push({ ...message, control: pending });
      pending = undefined;
      continue;
    }
    if (pending !== undefined) {
      sent.push(controlMessage(pending));
      pending = undefined;
    }

    sent.push(message);
    if (message.role !== "user") continue;

    const effort = turnEffortAt(messages, at, trajectory, controls);
    if (placed && effort === previous) continue;

    placed = true;
    previous = effort;
    pending = { ...controls.control, ...(effort === undefined ? {} : { effort }) };
  }
  if (pending !== undefined) sent.push(controlMessage(pending));

  return sent;
}

/**
 * The composition in progress: the pieces of the conversation in the chain order the harness reads them, a
 * compaction restarting the list with the summary and what the boundary preserved spliced at its anchor, then
 * composed as the harness normalizes them for the API, the per-turn control placed where the layout sends one.
 */
class Composer {
  readonly #trajectory: TrajectoryWithSteps;
  readonly #layout: Layout;
  readonly #tools: Tools;
  readonly #answers: ReadonlyMap<string, Block>;
  readonly #launches: ReadonlySet<string>;
  readonly #controls: TurnControls | undefined;
  readonly #composition: HistoryComposition;
  readonly #resultOrders: ResultOrders;
  #dropped: ComposedMessage[] = [];
  #items: Item[] = [];
  #summarized = false;

  // Read once the steps are all added, the pieces then standing as a compaction turn reads them.
  readonly #compactionHistory = once((): readonly Item[] =>
    this.#compactionOf(answeredAtEnd(this.#items)),
  );

  constructor(
    trajectory: TrajectoryWithSteps,
    layout: Layout,
    tools: Tools,
    composing: Omit<ComposeOptions, "turnOf">,
  ) {
    this.#trajectory = trajectory;
    this.#layout = layout;
    this.#tools = tools;
    this.#answers = composing.answers ?? new Map();
    this.#launches = composing.launches ?? new Set();
    this.#controls = composing.controls;
    this.#composition = composing.history ?? ROWS;
    this.#resultOrders = composing.resultOrders ?? [];
  }

  add(step: AdmittedStep, index: number): void {
    const stepId = stepIdAt(this.#trajectory, index);
    switch (step.kind) {
      case "response":
        this.#addAgent(step, stepId, index);
        return;
      case "compaction":
        this.#addCompaction(step, stepId);
        return;
      case "turn": {
        if (step.step.source !== "user") {
          this.#addSystem(step, stepId);
          return;
        }

        const persons = isPersonsTurn(step.step);
        this.#items.push(this.#item("user", null, step.step, stepId, persons, userBlocksOf(step)));
        if (persons) this.#addHistoryRows({ index, at: "turn" });
        return;
      }
      default:
        step satisfies never;
    }
  }

  /** What the history a compaction sends shows, its calls paired as the harness sends them: whether it ends in a response, and how many responses it holds. */
  get facts(): HistoryFacts {
    const sent = paired(this.#compactionHistory()).filter(
      (item) => item.kind !== "attachment" && !sendsNothing(item),
    );

    return {
      answered: sent.at(-1)?.kind === "assistant",
      responses: sent.filter((item) => item.kind === "assistant").length,
      summarized: this.#summarized,
    };
  }

  // Whether the history's tail (`items`) awaits a response: the last row that sends as a user message after the
  // last response row decides, as the merged message's last row does (mergedUser): a person's prompt or a tool
  // result awaits one, the harness's own text does not. The harness's own response row counts as a response though
  // an API error's sends nothing. A tool result under an uncommitted stop row awaits none: the harness never sent
  // it, so the turn joins its message.
  #awaitedOf(items: readonly Item[]): boolean {
    const visible = paired(items);
    const response = visible.findLastIndex((item) => item.kind === "assistant");
    const last = visible.slice(response + 1).findLast((item) => item.owner && !sendsNothing(item));

    return (last?.awaited ?? false) && !this.#stopped();
  }

  // Whether the conversation's pieces end in a results piece and then an uncommitted stop row, the rows the harness
  // keeps unrendered between them aside (the budget it persisted after the result); a stop after a response, or
  // one a row of the conversation follows, is not that shape (GAPS `max-turns-stop`).
  #stopped(): boolean {
    const pieces = this.#items.filter((item) => item.kind !== "attachment" || item.stop);
    const [previous, last] = pieces.slice(-2);

    return last?.stop === true && previous?.kind === "results";
  }

  /** What the steps compose, with `turn` added as the harness adds it: the messages, every message seen on the way, whether the history's tail awaited a response, and the first message's text. */
  finish(turn: TurnItems | undefined): Composition {
    const history = turn === undefined ? this.#items : this.#history(turn);
    const awaited = this.#awaitedOf(history);
    const items = turn === undefined ? history : this.#withTurn(turn, history, awaited);
    const messages = this.#controlled(compose(items, this.#layout, this.#tools));

    return {
      messages,
      seen: [...this.#dropped, ...messages],
      awaited,
      firstText: firstTextOf(items),
    };
  }

  // The composed messages with the per-turn control where the layout sends system turns; no string under the
  // reminders layout drew one (GAPS `per-turn-control`), so there the messages stand as composed.
  #controlled(composed: readonly Composed[]): ComposedMessage[] {
    const messages = composed.map((item) => item.message);

    return this.#layout === "reminders"
      ? messages
      : withTurnControls(messages, this.#controls, this.#trajectory);
  }

  // The rows one process from the first step wrote at a place of the history, as items after the place's own.
  #addHistoryRows(place: HistoryPlace): void {
    if (this.#composition.kind !== "process") return;

    this.#items.push(...attachmentItems(this.#composition.rowsAt(place)));
  }

  // The turn's pieces as the harness writes them: the history the turn summarizes or continues (`history`, its
  // last calls answered), the rows it queues, the text row, then its attachments; a prompt or tool result the
  // resume found unanswered gets the harness's own response before a user turn. The compaction prompt names no
  // message of its own: it is the turn's block of the message it joins. A queued row is a text of the harness's
  // own, never the person's: it takes the seam newline and gives one, and the resume answers it with nothing
  // (measured on the background agents' notification, GAPS `resume-announcements`).
  #withTurn(turn: TurnItems, history: readonly Item[], awaited: boolean): Item[] {
    const queued = (turn.kind === "user" ? turn.queued : []).map(
      ({ text, origin }): MessageItem => ({
        kind: "user",
        side: null,
        blocks: [{ type: TEXT, text }],
        origin: { from: "turn" },
        blockOrigins: [origin],
        owner: false,
        rows: [],
        awaited: false,
        meta: true,
        called: false,
        tail: false,
        stop: false,
      }),
    );
    const attachments = attachmentItems(turn.attachments);
    const text: MessageItem = {
      kind: "user",
      side: null,
      blocks: [{ type: TEXT, text: turn.text }],
      origin: { from: "turn" },
      blockOrigins: [undefined],
      owner: turn.kind === "user",
      rows: [],
      awaited: turn.kind === "user",
      meta: false,
      called: false,
      tail: false,
      stop: false,
    };
    const response: ResponseItem[] =
      awaited && turn.kind === "user"
        ? [
            {
              kind: "assistant",
              side: null,
              blocks: syntheticResponse().content,
              origin: RESPONSE_ORIGIN,
              blockOrigins: [undefined],
              owner: true,
              rows: [],
              awaited: false,
              meta: false,
              called: false,
              unanswered: [],
              tail: false,
              stop: false,
            },
          ]
        : [];

    return [...history, ...response, ...queued, text, ...attachments];
  }

  // The history a turn continues or summarizes, the calls its last response left without a result row answered
  // first (answeredAtEnd); a compaction's is read once, the prompt's facts reading the same.
  #history(turn: TurnItems): readonly Item[] {
    return turn.kind === "compaction" ? this.#compactionHistory() : answeredAtEnd(this.#items);
  }

  // What a compaction summarizes: the history less the response after the last call's results when no prompt of the
  // person's followed that call, so the prompt joins the results' message; a background launch's result among the
  // pieces, a user turn after the last call, or no call at all, sends the whole history (GAPS `compaction-tail`).
  #compactionOf(items: readonly Item[]): readonly Item[] {
    const lastCall = items.findLastIndex((item) => item.called);
    const after = items.slice(lastCall + 1);
    const response = after.findIndex((item) => item.kind === "assistant");
    if (lastCall === -1 || response === -1) return items;
    if (items.some((item) => item.kind === "results" && item.launches.length > 0)) {
      return items;
    }
    if (after.some((item) => item.kind === "user" && item.awaited)) return items;

    return items.toSpliced(lastCall + 1 + response, 1);
  }

  // A piece of step `step`: an attachment with its blocks' part origins and the flags only an attachment carries,
  // else a message piece; `blocks` are the step's blocks as the walk admitted them, or the ones the caller renders.
  #item(
    kind: "attachment",
    side: RenderedRole,
    step: Step,
    stepId: number,
    awaited: boolean,
    blocks: readonly Block[],
  ): AttachmentItem;
  #item(
    kind: "assistant",
    side: RenderedRole,
    step: Step,
    stepId: number,
    awaited: boolean,
    blocks: readonly Block[],
  ): ResponseItem;
  #item(
    kind: MessageItem["kind"],
    side: RenderedRole,
    step: Step,
    stepId: number,
    awaited: boolean,
    blocks: readonly Block[],
  ): MessageItem;
  #item(
    kind: "user" | "assistant" | "attachment",
    side: RenderedRole,
    step: Step,
    stepId: number,
    awaited: boolean,
    blocks: readonly Block[],
  ): MessageItem | ResponseItem | AttachmentItem {
    const fields: ItemFields = {
      side,
      blocks,
      origin: { from: "step", step: stepId },
      blockOrigins:
        kind === "attachment"
          ? blocks.map((_block, part): Origin => ({ from: "part", step: stepId, part }))
          : blocks.map(() => undefined),
      owner: kind !== "attachment",
      rows: rowUuids(step),
      awaited,
      meta: false,
      called: false,
      tail: kind === "user" && tailOf(step) !== undefined,
      stop: false,
    };
    if (kind === "assistant") return { ...fields, kind, unanswered: [] };
    if (kind !== "attachment") return { ...fields, kind };
    return {
      ...fields,
      kind,
      joining: joiningOf(attachmentKindOf(step)),
      replayed: true,
      sentOnce: false,
    };
  }

  #addAgent(response: AdmittedResponse, stepId: number, index: number): void {
    const process = this.#composition.kind === "process" ? this.#composition : undefined;
    const { step, plan } = response;
    const answered =
      inLiveOrder(plan, this.#resultOrders) ??
      (process === undefined ? plan.results : inCompletionOrder(plan.results));
    const actions = step.actions ?? [];
    const own = callsLast(response.blocks).map(asModelCalled);
    const blocks = process === undefined ? own : own.map((block) => process.returned(block));
    this.#items.push({
      ...this.#item("assistant", null, step, stepId, false, blocks),
      origin: responseOrigin(stepId, blocks),
      called: actions.length > 0,
      unanswered: differenceBy(
        actions,
        answered.map((result) => result.action),
        (action) => action.action_id,
      ).map((action) => action.action_id),
    });
    if (answered.length === 0) return;

    // Each result as the harness answers its call on resume, the first result row in the written file for it, else
    // over the block its row's record kept for it, the plan the writer writes by, with the result's content as the
    // walk admitted it; under one process the harness's own result fields come over it.
    const resultBlocks = answered.map(({ action, content }) => {
      const block =
        this.#answers.get(action.action_id) ??
        resultBlock(action, plan.places.get(action.action_id)?.template, content);

      return process === undefined ? block : process.result(block, action.name);
    });
    const rows = answered.flatMap(({ action }) => rowUuids(action));
    this.#items.push(
      resultsItem(
        resultBlocks,
        responseOrigin(stepId, resultBlocks),
        rows,
        rows.filter((uuid) => this.#launches.has(uuid)),
      ),
    );
    this.#addHistoryRows({ index, at: "results" });
  }

  // A system step sent as a user message is a meta row (what a step from elsewhere becomes) or a compaction
  // summary, neither of which the harness's resume answers, and a meta row is never the conversation's first
  // message; a reminder is an attachment on its row's side, a row the harness renders at request time on the
  // side it renders them with the blocks it renders (one it sent once marked so), and an uncommitted stop row a
  // piece that sends nothing and marks the results before it pending; the harness's own response row goes as a
  // response of its own.
  #addSystem(turn: AdmittedTurn, stepId: number): void {
    const { step, record } = turn;
    if (turn.row.kind === SYNTHETIC_KIND) {
      this.#addSynthetic(turn, stepId);
      return;
    }

    // A notice goes by the text the harness sends for its subtype (sentNoticeText), whatever its step's own part
    // holds: the local command's output as the user's, any other notice as nothing.
    if (turn.row.kind === NOTICE_KIND) {
      const notice = sentNoticeText(step, record);
      if (notice !== undefined) this.#addMessageStep(turn, stepId, notice);
      return;
    }

    const placement = placementOf(step);
    if (!hasOwnContent(step)) {
      this.#addUnrendered(step, stepId);
      return;
    }
    if (placement === null) return;

    if (placement === "message") {
      this.#addMessageStep(turn, stepId, undefined);
      return;
    }

    this.#items.push(
      this.#item("attachment", placement, step, stepId, false, blocksOfContent(turn.content)),
    );
  }

  // A system step with no text of its own: an uncommitted stop row, or a row the harness renders at request time.
  #addUnrendered(step: Step, stepId: number): void {
    if (isUncommittedStop(step)) {
      this.#items.push({
        ...this.#item("attachment", null, step, stepId, false, []),
        stop: true,
      });
      return;
    }

    const rendered = renderedAtRequest(step);
    if (rendered === undefined) return;

    this.#items.push({
      ...this.#item("attachment", rendered.side, step, stepId, false, rendered.blocks),
      blockOrigins: rendered.blocks.map(() => undefined),
      replayed: false,
      sentOnce: rendered.sentOnce,
    });
  }

  // A system step sent as a user message: a notice sends the text the harness sends for its subtype
  // (sentNoticeText), any other step its own blocks; a compaction summary kept as a step of its own marks the
  // history summarized.
  #addMessageStep(turn: AdmittedTurn, stepId: number, notice: string | undefined): void {
    const { step } = turn;
    const blocks: Block[] =
      notice === undefined ? blocksOfContent(turn.content) : [{ type: TEXT, text: notice }];
    const { kind } = turn.row;
    if (kind === COMPACT_SUMMARY_KIND) this.#summarized = true;

    this.#items.push({
      ...this.#item("user", null, step, stepId, false, blocks),
      meta: kind === "meta" || kind === NOTICE_KIND,
    });
  }

  // The harness's own response row closes the turn before it as any response does, and goes out by its flag
  // (fenced resumes of planted rows under claude-fable-5-1, GAPS synthetic-row): one flagged as an API error's
  // sends nothing, so the user turn before it merges into the next user message; one under the synthetic model
  // alone (an interrupt's) is sent as the assistant message it stores.
  #addSynthetic(turn: AdmittedTurn, stepId: number): void {
    const { step } = turn;
    const row = turn.record?.entries[0]?.row;
    const blocks = row?.isApiErrorMessage === true ? [] : blocksOfContent(turn.content);
    this.#items.push({
      ...this.#item("assistant", null, step, stepId, false, blocks),
      origin: responseOrigin(stepId, blocks),
    });
  }

  // The list restarts with the summary; the rows the boundary preserved come back right after its anchor (the
  // summary, else before it), and the turn the harness had not answered yet after them.
  #addCompaction(compaction: AdmittedCompaction, stepId: number): void {
    const { step, summary } = compaction;
    const { preserved, anchor } = compactMetadataOf(step);
    this.#dropped.push(...this.#controlled(compose(this.#items, this.#layout, this.#tools)));
    const lastAssistant = this.#items.findLastIndex((item) => item.kind === "assistant");
    // A results piece kept by one of its rows keeps the launch rows the boundary kept, not a sibling it left behind.
    const kept = this.#items.flatMap((item): Item[] => {
      if (!item.rows.some((uuid) => preserved.has(uuid))) return [];
      if (item.kind !== "results") return [item];

      return [{ ...item, launches: item.launches.filter((uuid) => preserved.has(uuid)) }];
    });
    // A result the boundary did not keep stays behind with its response, and the turn read from its row's other
    // blocks with it: the harness sends nothing before its boundary that the boundary does not name.
    const tail = this.#items
      .slice(lastAssistant + 1)
      .filter((item) => item.kind !== "results" && !item.tail && !kept.includes(item));
    const summaryUuid = summaryRowUuid(step);
    this.#summarized = summary !== undefined;
    const summaryItem: Item[] =
      summary === undefined
        ? []
        : [this.#item("user", null, step, stepId, false, [{ type: TEXT, text: summary }])];
    this.#items =
      anchor !== undefined && anchor !== summaryUuid
        ? [...kept, ...summaryItem, ...tail]
        : [...summaryItem, ...kept, ...tail];
  }
}

// The rows a boundary preserves a step or a call by: its record's, and for a turn the row it is the tail of,
// which the boundary preserved whole with the result.
function rowUuids(owner: Step | Action): string[] {
  const record = "action_id" in owner ? recordOfAction(owner) : recordOf(owner);
  const tail = "action_id" in owner ? undefined : tailOf(owner);

  return [
    ...(record?.entries ?? []).flatMap((entry) =>
      typeof entry.row.uuid === "string" ? [entry.row.uuid] : [],
    ),
    ...(tail === undefined ? [] : [tail]),
  ];
}

/**
 * A response's answered calls in the order the harness wrote their result rows, the order the calls finished (the
 * build's two runs once had the probe's two reads swapped): where the writer places them, the plan's order
 * (resultPlanOf). The results go to the model in it, and a ToolSearch result's references count in it.
 */
export function inRowOrder(plan: ResultPlan): Action[] {
  return plan.results.map((group) => group.action);
}

// A response's results in the order the live request showed them (ResultOrders), where an entry's ids are the
// plan's answered calls and nothing else; none otherwise, the plan's own order then standing.
function inLiveOrder(plan: AdmittedPlan, orders: ResultOrders): AdmittedResult[] | undefined {
  if (orders.length === 0) return undefined;

  const byId = new Map(plan.results.map((result) => [result.action.action_id, result] as const));
  const order = orders.find(
    (entry) => entry.length === byId.size && entry.every((id) => byId.has(id)),
  );

  return order?.flatMap((id) => {
    const result = byId.get(id);

    return result === undefined ? [] : [result];
  });
}

// One process wrote a response's results as the calls finished: each answered call's `end_time`, which the reader
// stamps from its result row, where every one carries it; the writer's order otherwise.
function inCompletionOrder(results: readonly AdmittedResult[]): AdmittedResult[] {
  const times = results.map(({ action }) => action.end_time);
  if (!times.every((time): time is string => time !== undefined && isTimestamp(time))) {
    return [...results];
  }

  return results
    .map((result, at) => ({ result, time: times[at] as string }))
    .toSorted((a, b) => compareTimestamps(a.time, b.time) ?? 0)
    .map((entry) => entry.result);
}

// One item per attached row, on the side its row would name, naming the kind the derive put in.
function attachmentItems(attachments: readonly TurnAttachment[]): AttachmentItem[] {
  return attachments.map(
    ({ side, blocks, origins }): AttachmentItem => ({
      kind: "attachment",
      side,
      blocks,
      origin: origins[0] ?? { from: "turn" },
      blockOrigins: [...origins],
      owner: false,
      rows: [],
      awaited: false,
      meta: false,
      called: false,
      joining: "fold",
      replayed: false,
      tail: false,
      stop: false,
      sentOnce: false,
    }),
  );
}

/** What a compaction's boundary names: the rows preserved after it and the row they are spliced after. */
interface CompactMetadata {
  readonly preserved: ReadonlySet<string>;
  readonly anchor: string | undefined;
}

function compactMetadataOf(step: Step): CompactMetadata {
  const metadata = recordOf(step)?.entries[0]?.row.compactMetadata;
  const preserved = isJsonObject(metadata) ? metadata.preservedMessages : undefined;
  const uuids = isJsonObject(preserved) ? preserved.uuids : undefined;
  const anchor = isJsonObject(preserved) ? preserved.anchorUuid : undefined;

  return {
    preserved: new Set(
      Array.isArray(uuids) ? uuids.filter((uuid): uuid is string => typeof uuid === "string") : [],
    ),
    anchor: typeof anchor === "string" ? anchor : undefined,
  };
}

function summaryRowUuid(step: Step): string | undefined {
  const uuid = recordOf(step)?.entries[1]?.row.uuid;

  return typeof uuid === "string" ? uuid : undefined;
}

// Text the harness wrote in the user's voice is a user message of its own, and so is a step from elsewhere, which
// the writer stores as a meta row; a reminder rides in the user's message or in the system turn, as its row says.
// A notice never comes here: `#addSystem` composes it by `sentNoticeText` first.
function placementOf(step: Step): "message" | RenderedRole {
  const row = recordOf(step)?.entries[0]?.row;
  if (row === undefined || row.type === "user") return "message";

  const role = row.renderedRole;

  return role === "user" || role === "system" ? role : null;
}

/**
 * What a trajectory's steps compose: the messages, every message seen on the way, the dropped ones first, whether
 * the last message is a user turn the harness would answer before taking another, and the first message's text,
 * which the billing header follows.
 */
export interface Composition {
  readonly messages: readonly ComposedMessage[];
  readonly seen: readonly ComposedMessage[];
  readonly awaited: boolean;
  readonly firstText: string;
}

/** What the history a compaction sends shows before its prompt is added, which the prompt's wording follows (GAPS `compaction-prompt`). */
export interface HistoryFacts {
  /** Whether it ends in a response, so the prompt is a message of its own. */
  readonly answered: boolean;

  /** How many responses it holds. */
  readonly responses: number;

  /** Whether its latest boundary's summary stands in it, folded into the boundary or a step of its own, which the prompt then names as an earlier summary. */
  readonly summarized: boolean;
}

/** What a composition carries beyond the history's steps: each absent, the steps compose alone. */
export interface ComposeOptions {
  /** Builds the turn added from what the history shows, as the harness adds a turn. */
  readonly turnOf?: (history: HistoryFacts) => TurnItems;

  /** By call id, the block the harness answers a call with on resume, the first result row in the written file for it (GAPS forked-chain); the derive alone has any, and the writer composes each step's own. */
  readonly answers?: ReadonlyMap<string, Block>;

  /** The result rows a background launch left its status on, by uuid, read off the written rows (GAPS `compaction-tail`); the derive alone has any. */
  readonly launches?: ReadonlySet<string>;

  /** The per-turn control, placed where the layout sends one. */
  readonly controls?: TurnControls;

  /** How the steps the harness never wrote compose (HistoryComposition); as the written rows will stand without it. */
  readonly history?: HistoryComposition;

  /** The order the live request showed a response's results in, by call id, which a response whose calls are that set takes over the rows' or the completion order; empty, none does. */
  readonly resultOrders?: ResultOrders;
}

/** The messages a trajectory's steps compose under `layout` with `tools` at hand, and what `options` adds to them; the trajectory as the walk admitted it (session/admitted.ts), its blocks built. */
export function composeMessages(
  trajectory: AdmittedTrajectory,
  layout: Layout,
  tools: Tools,
  options: ComposeOptions = {},
): Composition {
  const { turnOf, ...composing } = options;
  const composer = new Composer(trajectory.entry, layout, tools, composing);
  for (const [index, step] of trajectory.steps.entries()) composer.add(step, index);

  return composer.finish(options.turnOf?.(composer.facts));
}

/** The forms the harness sent a composed message in, as its request index hashes them: as a later request sends it, its control under `CONTROL_KEY`, and, where it appended blocks once (the batching reminder's text), with them after the content. */
export function sentForms(message: ComposedMessage): HashedMessage[] {
  const later: HashedMessage = {
    role: message.role,
    content: message.content,
    [CONTROL_KEY]: message.control,
  };
  if (message.sentOnce === undefined) return [later];

  return [later, { ...later, content: [...message.content, ...message.sentOnce] }];
}

/** The effort the new turn runs at, for the body's own control, and the fallback for a turn whose rows carry none. */
export interface TurnEffort {
  readonly body: string | undefined;
  readonly fallback: JsonValue | undefined;
}

// A character the first message lacks hashes as the pad, so a three-letter message has its suffix too (measured).
function billingSuffix(firstText: string, version: string): string {
  const picked = BILLING_CHARS.map((at) => firstText[at] ?? BILLING_PAD).join("");

  return createHash("sha256")
    .update(`${BILLING_SALT}${picked}${version}`)
    .digest("hex")
    .slice(0, BILLING_SUFFIX_LENGTH);
}

/**
 * The system blocks with the billing header's suffix following `firstText` and its entrypoint clause `entrypoint`:
 * the clone's header carries the probe's, and the derived request's follow its own first message and the session's
 * rows (GAPS `launcher-owned`), as the user_id member and the user-agent do.
 */
export function withBillingHeader(
  system: JsonValue | undefined,
  firstText: string,
  entrypoint: string,
): JsonValue | undefined {
  const [header, ...rest] = Array.isArray(system) ? system : [];
  if (!isJsonObject(header) || typeof header.text !== "string") return system;

  const text = header.text
    .replace(
      BILLING_VERSION,
      (_match: string, key: string, version: string) =>
        `${key}${version}.${billingSuffix(firstText, version)};`,
    )
    .replace(BILLING_ENTRYPOINT, (_match: string, key: string) => `${key}${entrypoint};`);

  return [{ ...header, text }, ...rest];
}

/** The entrypoint the billing header among `system` names; none where the header or its clause is absent. */
export function headerEntrypoint(system: JsonValue | undefined): string | undefined {
  const [header] = Array.isArray(system) ? system : [];
  const text = isJsonObject(header) && typeof header.text === "string" ? header.text : "";

  return BILLING_ENTRYPOINT.exec(text)?.[2];
}

// The effort of the new turn: the settings' variable over the session's own (rows at xhigh beside a `low` variable
// drew low on the body and the new turn, xhigh on the first turn's own control), the body's own where neither names
// one; `maxEffortLevel` caps it, the default included (a cap of low alone drew low), and a stored turn above the
// cap is refused, its control under a cap being unmeasured, as is `max`, the level no capture sent as given.
export function effectiveEffort(
  settings: RequestSettings,
  efforts: StepEfforts,
  session: string | undefined,
  body: JsonObject,
  control: JsonObject | undefined,
): TurnEffort {
  const requested = settings.effort?.value ?? session;
  const { cap } = settings;
  if (cap === undefined) {
    if (settings.effort !== undefined && isMaxEffort(settings.effort.value)) {
      throw new Error(
        `${refusedBy(settings.effort)} to ${settings.effort.value}, the level no capture sent as given (GAPS settings-files); run with --live`,
      );
    }

    return { body: requested, fallback: requested ?? control?.effort };
  }

  const above = efforts.find((stored) => stored !== undefined && exceedsCap(stored, cap));
  if (above !== undefined) {
    throw new Error(
      `${refusedBy(cap)} to ${cap.value} under a stored turn at ${above}, whose control under a cap is unmeasured (GAPS settings-files); run with --live`,
    );
  }

  const own = isJsonObject(body[CONTROL_KEY]) ? body[CONTROL_KEY].effort : undefined;
  const bodyEffort = requested ?? (typeof own === "string" ? own : undefined);
  const fallback = requested ?? (typeof control?.effort === "string" ? control.effort : undefined);

  return {
    body: bodyEffort === undefined ? undefined : cappedEffort(bodyEffort, cap),
    fallback: fallback === undefined ? undefined : cappedEffort(fallback, cap),
  };
}

/** The attachments of the harness's rows of `kind` under `steps`, in step order. */
export function attachmentsOf(steps: readonly Step[], kind: string): JsonObject[] {
  return steps.flatMap((step) => {
    const attachment = attachmentOf(step);

    return attachment?.type === kind ? [attachment] : [];
  });
}

/**
 * The steps in the harness's context after its last compaction boundary, all of them where there is none: the
 * steps the boundary preserved (an automatic compaction keeps the last response and the turn that was running
 * with its attachment rows, which the harness reads as standing: a fenced check of a harness-compacted session at
 * 2.1.358, GAPS `auto-compaction`), then every step since it. They are the ones it looks in for a snapshot
 * row (after its own compaction with no row since, it built the prompt and tools afresh for the string and the
 * placement, measured under fable and sonnet-5-5 over a compacted fable session), and the ones whose attachment
 * rows a turn after the boundary reads its pieces against (GAPS `reopening-rows`).
 */
export function sinceCompaction(steps: readonly Step[]): readonly Step[] {
  const at = steps.findLastIndex((step) => step.compaction !== undefined);
  if (at === -1) return steps;

  const { preserved } = compactMetadataOf(steps[at] as Step);
  const kept = steps
    .slice(0, at)
    .filter((step) => rowUuids(step).some((uuid) => preserved.has(uuid)));

  return [...kept, ...steps.slice(at + 1)];
}
