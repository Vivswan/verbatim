// The request Claude Code would send at the next turn, built the way the harness builds it: the probe's own live
// request cloned from the profile the profile module handed over filled, its conversation replaced by the one the
// steps compose with the turn, the file-quoting reminders regenerated from the placement, the billing header's
// suffix recomputed for the conversation's first message, and the messages sent in the forms the harness gives
// them. The profile was built under the model string the request names, so what it shows is what that model
// draws: where the context pieces go (a system turn or wrapped blocks of the user message), whether a token
// budget reminder rides with every turn, whether the task reminder fires, whether an auto-mode note goes out with
// the date, and whether a per-turn control rides on the system message after the first; the derive reads each off
// the profile's own body and copies no table of models. A session this store wrote under the same model names
// the system blocks and tools of its last request, which stand in for the clone's. Every message names the step it
// renders, the turn, or the block the harness puts in; the reminders the derive regenerates name their kind, as the
// reader names the attachment rows they stand for.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { rootTrajectory } from "../../../atif/document/model.ts";
import type { TrajectoryWithSteps } from "../../../atif/document/records.ts";
import type {
  LiveRequests,
  Profile,
  SlotName,
  SlotSite,
  SlotValues,
} from "../../../profile/store/records.ts";
import { anthropic } from "../../../request/anthropic.ts";
import {
  type Origin,
  type PartOrigin,
  type Request,
  withOrigins,
} from "../../../request/records.ts";
import { wire } from "../../../request/util.ts";
import { messageOf } from "../../../shared/error.ts";
import type { JsonObject, JsonValue } from "../../../shared/json.ts";
import { isJsonObject } from "../../../shared/json.ts";
import type { HomePath, Placement, SessionDocument, Turn } from "../../contract/records.ts";
import { type Block, configFileOf, PROJECTS_DIR } from "../harness/records.ts";
import { projectSlug, sessionIdOf } from "../session/locate.ts";
import { responseBlocks } from "../store/parts.ts";
import { recordOf } from "../store/retained.ts";
import { replayTasks, TASK_TOOLS, taskList } from "../store/tasks.ts";
import { CONFIG_AGENTS_DIR, withAgentListing } from "./agents.ts";
import { instructionsText, memoryPath, memoryText, unwrapped, type Values } from "./blocks.ts";
import { CONFIG_SKILLS_DIR, withSkillListing } from "./skills.ts";
import {
  type ComposedMessage,
  composeMessages,
  isPersonsTurn,
  type Layout,
  layoutOf,
  type RequestIndex,
  requestIndexOf,
  SYSTEM_ROLE,
  type TurnAttachment,
  type TurnItems,
  type WireMessage,
} from "./wire.ts";

const EPHEMERAL = { type: "ephemeral" };
const TEXT = "text";
const INSTRUCTIONS_OPENING = "<system-reminder>\nCodebase and user instructions are shown below.";
const MEMORY_OPENING = "<system-reminder>\nAuto-memory is shown below.";

// The kinds of the blocks the derive puts in: the two reminders it regenerates, by the attachment kind the reader
// gives their rows, any other reminder cloned from the probe's opening, the system-side pieces, the two the
// harness adds by the model (the token budget, the task reminder), by their attachment kinds, and the per-turn
// control's own message, by its key.
const INSTRUCTIONS_KIND = "instructions";
const MEMORY_KIND = "memory";
const REMINDER_KIND = "reminder";
const SYSTEM_TURN_KIND = "system-turn";
const BUDGET_KIND = "total_tokens_reminder";
const TASK_KIND = "task_reminder";
const CONTROL_KIND = "output-config";

// The per-turn control's key on the system message after the conversation's first, under the 5-5 strings.
const CONTROL_KEY = "output_config";

// The system-side pieces the harness opens a session with, by their openings: the context pieces, which it writes
// at a session's first turn and again after a compaction of its own; the token budget, which some models draw with
// every turn of the person's; and the auto-mode note (its `auto_mode` row, drawn under claude-opus-5-5) and the
// date, which it writes among every opening turn's own reminders. Under one layout they are the system turn's
// pieces, under the other wrapped blocks of the user message.
const PIECE_OPENINGS = {
  environment: "# Environment",
  model: "You are powered by the model",
  deferred: "The following deferred tools",
  agents: "Available agent types for the Agent tool:",
  skills: "The following skills are available",
  autoMode: "While bypass permissions mode is active:",
  budget: "<total_tokens>",
  date: "Today's date is",
} as const;
const PIECE_KINDS = Object.keys(PIECE_OPENINGS) as PieceKind[];
const PIECE_SEPARATOR = "\n\n";

// The pieces a turn carries on its own at the opening and after the harness's compaction, the note before the date.
const TURN_PIECE_KINDS: ReadonlySet<PieceKind> = new Set(["autoMode", "date"]);

// The task reminder the harness adds at a prompt once this many assistant rows stand since the latest of the
// session's start, its own compaction, the last reminder, or the last task call (GAPS `task-reminder`); the probe
// draws it on its second turn under a model whose task tools are on, and from there the derive takes its text.
const TASK_OPENING = "The task tools haven't been used recently";
const TASK_REMINDER_ROWS = 10;

// The billing header's version suffix: a sha256 over this salt, which the 2.1.353 binary carries, three characters
// of the conversation's first message, and the version, cut to three hex digits (GAPS `billing-suffix`).
const BILLING_SALT = "59cf53e54c78";
const BILLING_CHARS = [4, 7, 20] as const;
const BILLING_PAD = "0";
const BILLING_SUFFIX_LENGTH = 3;
const BILLING_VERSION = /(cc_version=)(\d+\.\d+\.\d+)\.[0-9a-f]+;/;

// The sentence the compaction prompt's sixth item ends with when the history holds two user turns or more (five
// such compactions measured, none of seven with one): the probe's compaction had two, so the clone carries it.
const MULTI_TURN_NOTE = / This summarization request itself [^\n]*/;
const MULTI_TURN = 2;

/** How the harness meets a turn: a session it has not written yet or one verbatim wrote, the first turn after its own compaction, or one more turn. */
type Situation = "opening" | "reopening" | "continuing";

/** The kinds of the system-side pieces, by their openings; `head` is text before the first opening. */
type PieceKind = keyof typeof PIECE_OPENINGS | "head";

/** One system-side piece: which opening it starts with, and its text. */
interface SystemPiece {
  readonly kind: PieceKind;
  readonly text: string;
}

// A session the harness itself opened carries its attachment rows; one verbatim wrote has none, and the harness
// opens it afresh, so the derive opens it the same way.
function harnessOpened(trajectory: TrajectoryWithSteps): boolean {
  return trajectory.steps.some((step) => {
    const record = recordOf(step);

    return record?.entries[0]?.row.type === "attachment";
  });
}

function entrypointOf(trajectory: TrajectoryWithSteps, fallback: string): string {
  for (const step of trajectory.steps) {
    const record = recordOf(step);
    const entrypoint = record?.entries[0]?.row.entrypoint;
    if (typeof entrypoint === "string") return entrypoint;
  }

  return fallback;
}

function entrypointOfBody(body: JsonObject): string | undefined {
  const [first] = Array.isArray(body.system) ? body.system : [];
  const text = isJsonObject(first) && typeof first.text === "string" ? first.text : "";

  return /cc_entrypoint=([^;]+);/.exec(text)?.[1];
}

function withCache(block: Block): Block {
  return { ...block, cache_control: EPHEMERAL };
}

function messagesOf(body: JsonObject): WireMessage[] {
  if (!Array.isArray(body.messages)) return [];

  return body.messages.filter(isJsonObject).map((message) => ({
    role: message.role as WireMessage["role"],
    content:
      typeof message.content === "string"
        ? [{ type: TEXT, text: message.content }]
        : ((message.content ?? []) as Block[]),
  }));
}

function isReminderOf(block: Block, opening: string): boolean {
  return typeof block.text === "string" && block.text.startsWith(opening);
}

// The kind of a system-side piece a block or text opens with, or none.
function pieceKindOf(text: string): PieceKind | undefined {
  return PIECE_KINDS.find((kind) => kind !== "head" && text.startsWith(PIECE_OPENINGS[kind]));
}

// A captured block's text as its row carries it: the probe's blocks are as sent, so the one before the person's
// text ends in the newline the merge put there, outside its wrapper; every reader classifies the text without it.
function capturedText(block: Block): string | undefined {
  if (typeof block.text !== "string") return undefined;

  return block.text.endsWith("\n") ? block.text.slice(0, -1) : block.text;
}

// The user-side reminders the harness opens a turn with, as the probe's first message carried them, without the two
// that quote files, which are regenerated for the placement, and without the system-side pieces the reminders
// layout carries there as wrapped blocks.
function otherReminders(exemplar: WireMessage | undefined): Block[] {
  return (exemplar?.content ?? []).slice(0, -1).flatMap((block): Block[] => {
    const text = capturedText(block);
    if (text === undefined) return [block];
    if (
      isReminderOf(block, INSTRUCTIONS_OPENING) ||
      isReminderOf(block, MEMORY_OPENING) ||
      pieceKindOf(unwrapped(text)) !== undefined
    ) {
      return [];
    }

    return [{ ...block, text }];
  });
}

// The probe's system turn cut at each opening it carries, in the order found; text before the first opening, or
// a turn with none, is one piece, and a turn with no text is none.
function systemPieces(text: string): SystemPiece[] {
  const found = PIECE_KINDS.flatMap((kind) =>
    kind === "head" ? [] : [{ kind, at: text.indexOf(PIECE_OPENINGS[kind]) }],
  )
    .filter((piece) => piece.at !== -1)
    .sort((a, b) => a.at - b.at);
  if (found.length === 0) return text === "" ? [] : [{ kind: "head", text }];

  const pieces = found.map((piece, index) => ({
    kind: piece.kind,
    text: text.slice(piece.at, found[index + 1]?.at).replace(/\n\n$/, ""),
  }));
  const head = text.slice(0, found[0]?.at);

  return head === "" ? pieces : [{ kind: "head", text: head.replace(/\n\n$/, "") }, ...pieces];
}

// The harness opens a session it has not written with the context pieces and the turn's reminders; the first turn
// of the person's after a compaction of its own gets the turn's reminders again, the context pieces standing in the
// rows the compaction wrote; one more turn on a session it wrote gets neither.
function situationOf(trajectory: TrajectoryWithSteps): Situation {
  if (!harnessOpened(trajectory)) return "opening";

  const { steps } = trajectory;
  const compaction = steps.findLastIndex((step) => step.compaction !== undefined);
  if (compaction === -1) return "continuing";

  return steps.slice(compaction + 1).some(isPersonsTurn) ? "continuing" : "reopening";
}

function injected(kind: string): Origin {
  return { from: "injected", kind };
}

// One attachment row per block, as the harness writes each piece and each probe reminder as a row of its own.
function rowsOn(
  side: TurnAttachment["side"],
  blocks: readonly Block[],
  kind: string,
): TurnAttachment[] {
  return blocks.map((block) => ({ side, blocks: [block], origins: [injected(kind)] }));
}

// The system-side pieces the probe's opening carried, as captured: under the system-turns layout the system turn's
// text cut at the openings, under the reminders layout the wrapped blocks of the first user message that open with
// one, each unwrapped. The listings are recomputed where a piece is emitted, not here.
function openingPieces(messages: readonly WireMessage[]): SystemPiece[] {
  const [opening, systemTurn] = messages;
  if (systemTurn?.role === SYSTEM_ROLE) {
    const text = systemTurn.content
      .flatMap((block) => (typeof block.text === "string" ? [block.text] : []))
      .join(PIECE_SEPARATOR);

    return systemPieces(text);
  }

  return (opening?.content ?? []).flatMap((block): SystemPiece[] => {
    const captured = capturedText(block);
    if (captured === undefined) return [];
    const text = unwrapped(captured);
    const kind = pieceKindOf(text);

    return kind === undefined ? [] : [{ kind, text }];
  });
}

// The task reminder's text, from the probe's last user turn, which drew it under a model whose task tools are on;
// none where the probe drew none, and then the derive never adds one. The text's own trailing newline stays inside
// the wrapper.
function taskReminderText(messages: readonly WireMessage[]): string | undefined {
  const last = messages.findLast((message) => message.role === "user");
  for (const block of last?.content ?? []) {
    const text = capturedText(block);
    if (text !== undefined && unwrapped(text).startsWith(TASK_OPENING)) return unwrapped(text);
  }

  return undefined;
}

// Whether the task reminder is due at the next prompt: the assistant rows (one per block) since the latest of the
// session's start, a compaction boundary (the harness's own or one verbatim wrote, measured alike), the last
// reminder, or the last task call (that call's row excluded, the blocks after it counted) reach the count.
function taskReminderDue(
  trajectory: TrajectoryWithSteps,
  blobs: SessionDocument["blobs"],
): boolean {
  let rows = 0;
  for (const step of trajectory.steps) {
    const row = recordOf(step)?.entries[0]?.row;
    const resets =
      step.compaction !== undefined ||
      (row?.type === "attachment" &&
        isJsonObject(row.attachment) &&
        row.attachment.type === TASK_KIND);
    if (resets) {
      rows = 0;
      continue;
    }
    if (step.source !== "agent") continue;

    const blocks = responseBlocks(step, blobs);
    const lastTask = blocks.findLastIndex(
      (block) =>
        block.type === "tool_use" && typeof block.name === "string" && TASK_TOOLS.has(block.name),
    );
    rows = lastTask === -1 ? rows + blocks.length : blocks.length - lastTask - 1;
  }

  return rows >= TASK_REMINDER_ROWS;
}

function asBlocks(pieces: readonly SystemPiece[]): Block[] {
  return pieces.map((piece) => ({ type: TEXT, text: piece.text }));
}

// The order the harness writes a turn's reminder rows in, which decides where a newline joins two texts: the
// context pieces when the session opens, the task reminder when due, the token budget under a model that draws
// one, the auto-mode note under one that draws it (its order against the budget unmeasured, no string drawing
// both), the instruction and memory reminders, the date, then the attribution and whatever else the probe's first
// message carried; a turn on a session the harness wrote gets the task reminder and the budget alone. `task` is
// the reminder's text when it is due, else nothing.
function openingAttachments(
  situation: Situation,
  messages: readonly WireMessage[],
  placement: Placement,
  task: string | undefined,
): TurnAttachment[] {
  const [opening] = messages;
  const pieces = openingPieces(messages);
  const ofKind = (kind: PieceKind): SystemPiece[] => pieces.filter((piece) => piece.kind === kind);
  // The listings are read off the placement only for the context pieces an opening emits; a listing left empty
  // (every bundled skill a probe's, none in the placement) drops its piece, as the harness sends none.
  const listed = (piece: SystemPiece): SystemPiece => ({
    ...piece,
    text: withAgentListing(withSkillListing(piece.text, placement), placement),
  });
  const context =
    situation === "opening"
      ? pieces
          .filter((piece) => piece.kind !== "budget" && !TURN_PIECE_KINDS.has(piece.kind))
          .map(listed)
          .filter((piece) => piece.text !== "")
      : [];
  const taskRows =
    task === undefined ? [] : rowsOn("system", [{ type: TEXT, text: task }], TASK_KIND);
  const budgetRows = rowsOn("system", asBlocks(ofKind("budget")), BUDGET_KIND);
  if (situation === "continuing") return [...taskRows, ...budgetRows];

  // The instructions row renders the memory reminder as its second fragment, so no newline parts the two.
  const files: Block[] = [];
  const kinds: Origin[] = [];
  for (const [text, kind] of [
    [instructionsText(placement), INSTRUCTIONS_KIND],
    [memoryText(placement), MEMORY_KIND],
  ] as const) {
    if (text === undefined) continue;
    files.push({ type: TEXT, text });
    kinds.push(injected(kind));
  }

  return [
    ...rowsOn("system", asBlocks(context), SYSTEM_TURN_KIND),
    ...taskRows,
    ...budgetRows,
    ...rowsOn("system", asBlocks(ofKind("autoMode")), SYSTEM_TURN_KIND),
    ...(files.length === 0 ? [] : [{ side: "user" as const, blocks: files, origins: kinds }]),
    ...rowsOn("system", asBlocks(ofKind("date")), SYSTEM_TURN_KIND),
    ...rowsOn("user", otherReminders(opening), REMINDER_KIND),
  ];
}

function promptText(exemplars: LiveRequests, prompts: number): string {
  const last = messagesOf(exemplars.compact ?? {}).at(-1);
  const block = last?.content.at(-1);
  if (last?.role !== "user" || block?.type !== TEXT || typeof block.text !== "string") {
    throw new Error("the profile's compaction request does not end in the compaction prompt");
  }

  return prompts < MULTI_TURN ? block.text.replace(MULTI_TURN_NOTE, "") : block.text;
}

// The turn as the harness adds it: a user turn's text, and with it the reminders the situation calls for, the
// listings recomputed for the placement; a compaction on a session the harness opens attaches the turn's own pieces
// alone, the date and the auto-mode note where the model draws one (the e2e's written members), nothing on one it
// wrote. The probe's turn body is read once here for every reader.
function turnItemsOf(
  turn: Turn,
  document: SessionDocument,
  trajectory: TrajectoryWithSteps,
  exemplars: LiveRequests,
  placement: Placement,
  prompts: number,
): TurnItems {
  const situation = situationOf(trajectory);
  const messages = messagesOf(exemplars.turn);
  if (turn.type === "compact") {
    // The turn's own pieces alone, so no placement file is read for a turn that sends none of them.
    const own =
      situation === "opening"
        ? openingPieces(messages).filter((piece) => TURN_PIECE_KINDS.has(piece.kind))
        : [];

    return {
      kind: "compaction",
      text: promptText(exemplars, prompts),
      attachments: rowsOn("system", asBlocks(own), SYSTEM_TURN_KIND),
    };
  }

  // The count is taken only where the probe drew a task reminder at all; with tasks on file the list follows the
  // text (GAPS `task-list`).
  const text = taskReminderText(messages);
  const task =
    text !== undefined && taskReminderDue(trajectory, document.blobs)
      ? `${text}${taskList(replayTasks(trajectory))}`
      : undefined;

  return {
    kind: "user",
    text: turn.text,
    attachments: openingAttachments(situation, messages, placement, task),
  };
}

// A session this store wrote names the system blocks and tools of its last request, which stand in for the clone's
// when that request went to the wire model this request goes to (the row's own `params.model`), behind the billing
// header the clone keeps, with the cache breakpoints the harness puts on every prompt block. A last request under
// another model keeps the clone's, since the prompt and the tools follow the model.
function ownShape(index: RequestIndex, body: JsonObject, model: string): JsonObject {
  const last = index.requests.at(-1);
  const shape = last === undefined ? undefined : index.shapes.get(last.shapeHash);
  if (shape === undefined || last?.params.model !== model) return {};

  const [header] = Array.isArray(body.system) ? body.system : [];
  const system = [...(header === undefined ? [] : [header]), ...shape.shape.system.map(withCache)];

  return { system: system as unknown as JsonObject[], tools: shape.shape.tools };
}

// A character the first message lacks hashes as the pad, so a three-letter message has its suffix too (measured).
function billingSuffix(firstText: string, version: string): string {
  const picked = BILLING_CHARS.map((at) => firstText[at] ?? BILLING_PAD).join("");

  return createHash("sha256")
    .update(`${BILLING_SALT}${picked}${version}`)
    .digest("hex")
    .slice(0, BILLING_SUFFIX_LENGTH);
}

// The clone's header carries the probe's suffix; the derived request's follows its own first message.
function withBillingSuffix(
  system: JsonValue | undefined,
  firstText: string,
): JsonValue | undefined {
  const [header, ...rest] = Array.isArray(system) ? system : [];
  if (!isJsonObject(header) || typeof header.text !== "string") return system;

  const text = header.text.replace(
    BILLING_VERSION,
    (_match: string, key: string, version: string) =>
      `${key}${version}.${billingSuffix(firstText, version)};`,
  );

  return [{ ...header, text }, ...rest];
}

function withoutCache(block: Block): Block {
  const { cache_control: _cache, ...rest } = block;

  return rest;
}

// The harness marks the last block of the last message as the cache breakpoint before a compaction prompt is
// added, so the mark stays on the message before the one the prompt joined; the derive marks nothing earlier.
function withBreakpoint(messages: readonly ComposedMessage[], at: number): ComposedMessage[] {
  return messages.map((message, index) => {
    const blocks = message.content.map(withoutCache);
    const last = blocks.at(-1);
    if (index !== at || last === undefined) return { ...message, content: blocks };

    return { ...message, content: [...blocks.slice(0, -1), withCache(last)] };
  });
}

// The message the turn's own text stands in: its own, or the one the compaction prompt joined.
function turnMessageIndex(messages: readonly ComposedMessage[]): number {
  return messages.findLastIndex(
    (message) =>
      message.origin.from === "turn" ||
      message.blockOrigins.some((origin) => origin?.from === "turn"),
  );
}

/** A composed message as it goes out: with the per-turn control the harness puts on one message of the request, where its profile shows one. */
interface SentMessage extends ComposedMessage {
  readonly control?: JsonValue;
}

// The per-turn control as the profile's cloned body shows it on its own second message, where that one is a system
// message carrying the key; none otherwise, and then the derive adds nothing.
function turnControlOf(body: JsonObject): JsonValue | undefined {
  const second = Array.isArray(body.messages) ? body.messages[1] : undefined;

  return isJsonObject(second) && second.role === SYSTEM_ROLE ? second[CONTROL_KEY] : undefined;
}

// The harness puts the control on the system message right after the conversation's first message; where none
// follows it (a history verbatim wrote, the summary after the harness's own compaction) a system message with no
// content stands there to carry it, which neither body the profile keeps shows and every live check did; later
// system turns carry none. The breakpoint is placed before, so it never lands on the message with no blocks.
function withTurnControl(
  messages: readonly ComposedMessage[],
  control: JsonValue | undefined,
): readonly SentMessage[] {
  const sent: readonly SentMessage[] = messages;
  if (control === undefined) return sent;
  const second = sent[1];
  if (second?.role === SYSTEM_ROLE) return sent.with(1, { ...second, control });

  return sent.toSpliced(1, 0, {
    role: SYSTEM_ROLE,
    content: [],
    control,
    origin: injected(CONTROL_KIND),
    blockOrigins: [],
  });
}

// A user or system message of one plain text block goes out as a string; a block that carries anything else (a
// cache mark, a citation) and every response keep the list form, as every request of the probe showed; the
// per-turn control goes out as the message's own key.
function asSent(message: SentMessage): JsonObject {
  const [block] = message.content;
  const plain =
    message.role !== "assistant" &&
    message.content.length === 1 &&
    block?.type === TEXT &&
    typeof block.text === "string" &&
    Object.keys(block).length === 2;

  return wire({
    role: message.role,
    content: plain ? (block.text as string) : (message.content as unknown as JsonObject[]),
    [CONTROL_KEY]: message.control,
  });
}

// The composed messages with the turn's breakpoint: on the last message, or before the compaction prompt's.
function withTurnBreakpoint(composed: readonly ComposedMessage[], turn: Turn): ComposedMessage[] {
  const at = turn.type === "compact" ? turnMessageIndex(composed) - 1 : composed.length - 1;

  return withBreakpoint(composed, at);
}

// The origins the composed messages name, in the shape the parsed request takes them back in: every system block
// is the profile's prompt (its header included), each message its own, each block with one of its own by index.
function composedOrigins(
  messages: readonly ComposedMessage[],
  system: number,
): Parameters<typeof withOrigins>[1] {
  return {
    system: Array.from({ length: system }, () => ({ from: "prompt" }) as const),
    messages: messages.map((message) => message.origin),
    parts: messages.flatMap((message, at) =>
      message.blockOrigins.flatMap((origin, part): PartOrigin[] =>
        origin === undefined ? [] : [{ message: at, part, origin }],
      ),
    ),
  };
}

function deviceId(placement: Placement): string {
  const { root, path } = configFileOf(placement);
  const file = join(placement[root], path);
  if (!existsSync(file)) return "";

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file} is not JSON: ${messageOf(error)}`);
  }

  return isJsonObject(parsed) && typeof parsed.userID === "string" ? parsed.userID : "";
}

function metadataOf(values: Values, sessionId: string): JsonObject {
  return {
    user_id: JSON.stringify({
      device_id: deviceId(values.placement),
      account_uuid: "",
      session_id: sessionId,
      cc_entrypoint: values.entrypoint,
    }),
  };
}

/** Where the harness prints a slot: the value as it is, and the workspace besides as its projects/ folder slug, which the memory directory the system prompt names carries. */
export function slotSite(name: SlotName, value: string): readonly SlotSite[] {
  const own = { before: "", text: value };
  if (name !== "cwd") return [own];

  return [own, { before: `${PROJECTS_DIR}/`, text: projectSlug(resolve(value)), form: "slug" }];
}

/** What the harness reads under the homes for a request: the config directory's skills, agents, and memory file for the workspace, and the config file where the layout keeps it. */
export function placementPaths(placement: Placement): readonly HomePath[] {
  return [
    { root: "home", path: CONFIG_SKILLS_DIR },
    { root: "home", path: CONFIG_AGENTS_DIR },
    { root: "home", path: memoryPath(placement.workspace) },
    configFileOf(placement),
  ];
}

/**
 * The request the harness would send next for `document`, at `turn`, placed in `placement`. `profile` arrives with
 * its slots filled by the profile module and was built under the model string the request names, so its turn body
 * carries the `model` the harness sends for that string (an alias, a context tag, or a capital rewritten), the
 * layout the derive composes in, and the per-turn control the harness puts on one message; `slots` holds the
 * values the caller fixed; an image's bytes come from the document's blobs.
 *
 * @throws {Error} the document has no main trajectory, the profile's compaction request ends in no prompt, or an
 *   image names a blob the document lacks
 */
export function deriveRequest(
  document: SessionDocument,
  profile: Profile,
  turn: Turn,
  placement: Placement,
  _slots: SlotValues,
): Request {
  const main = rootTrajectory(document.trajectory);
  const index = requestIndexOf(main);
  const exemplars = profile.request;
  const body =
    turn.type === "compact" && exemplars.compact !== null ? exemplars.compact : exemplars.turn;
  const model = String(body.model ?? profile.model);
  const values: Values = {
    placement,
    entrypoint: entrypointOf(main, entrypointOfBody(body) ?? ""),
  };
  const layout: Layout = layoutOf(exemplars.turn);
  const composition = composeMessages(main, document.blobs, layout, (history) =>
    turnItemsOf(turn, document, main, exemplars, placement, history.prompts),
  );
  const messages = withTurnControl(
    withTurnBreakpoint(composition.messages, turn),
    turnControlOf(body),
  );
  const shaped: JsonObject = { ...body, ...ownShape(index, body, model) };
  const system = withBillingSuffix(shaped.system, composition.firstText);
  const wire: JsonObject = {
    ...shaped,
    ...(system === undefined ? {} : { system }),
    model,
    metadata: metadataOf(values, sessionIdOf(main.trajectory_id)),
    messages: messages.map(asSent),
  };
  const parsed = anthropic.parse(wire, profile.harness);

  return withOrigins(parsed, composedOrigins(messages, parsed.system?.length ?? 0));
}
