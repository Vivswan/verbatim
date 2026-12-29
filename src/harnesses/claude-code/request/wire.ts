// The wire messages Claude Code sends for a conversation, composed from ATIF steps as the harness normalizes its
// rows for the API, which two fenced sessions of 2.1.353 showed: the reminders of a turn bubble up above its user
// rows, adjacent user pieces merge into one message with a newline between touching texts and the tool results
// first, a system-side reminder stands apart and the system turn goes after the user message, one assistant
// message per response, and after a compaction the summary with what the boundary preserved spliced at its anchor.
// Each message names the step it renders, and a block another step or the derive holds names that step and part. A
// trajectory that came from this store also carries the harness's own request index, read here for the system
// blocks and tools its last request named.

import type { Blobs } from "../../../atif/document/blobs.ts";
import { stepIdAt } from "../../../atif/document/model.ts";
import type {
  Action,
  ContentPart,
  Step,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import { verbatimExtension } from "../../../atif/document/records.ts";
import { callsOrigin, type Origin } from "../../../request/records.ts";
import { isJsonObject } from "../../../shared/json.ts";
import type {
  ApiRequestRow,
  ApiRequestShapeRow,
  Block,
  RenderedRole,
  RowRecord,
  StoreRow,
  TrajectoryRecord,
} from "../harness/records.ts";
import { resultBlock } from "../session/write.ts";
import { contentOfParts, responseBlocks } from "../store/parts.ts";
import { unwrapped } from "./blocks.ts";

const TEXT = "text";
const TOOL_RESULT = "tool_result";
const TOOL_USE = "tool_use";
const SYSTEM_TURN_JOINER = "\n\n";
const NO_RESPONSE = "No response requested.";
const SYNTHETIC_TEXT =
  /^(?:<|\[Request interrupted|This session is being continued|The user doesn't want|No response requested|.{0,80} sent a message)/;
const RESPONSE_ORIGIN: Origin = { from: "injected", kind: "response" };

/** Whether a user text is the harness's own (a command, its output, a reminder, a notice), never a turn of the person's, so its resume gives it no response. */
export function isSyntheticText(text: string): boolean {
  return SYNTHETIC_TEXT.test(text);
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
}

/** The harness's request index as a trajectory carries it: every request and shape row, in file order. */
export interface RequestIndex {
  readonly requests: readonly ApiRequestRow[];
  readonly shapes: ReadonlyMap<string, ApiRequestShapeRow>;
}

/** One reminder row the harness attaches to a turn: the fragments it renders, on the side the row would name, each naming the kind the derive put in. */
export interface TurnAttachment {
  readonly side: "user" | "system";
  readonly blocks: readonly Block[];
  readonly origins: readonly Origin[];
}

/** What a turn adds to the conversation: the person's text or the harness's compaction prompt as one more user row, and the reminders the harness attaches with the turn, in the order it writes their rows. */
export interface TurnItems {
  readonly kind: "user" | "compaction";
  readonly text: string;
  readonly attachments: readonly TurnAttachment[];
}

/** One piece of the conversation in chain order: a row's message, an attachment, or a response. */
interface Item {
  readonly kind: "user" | "results" | "assistant" | "attachment";

  /** An attachment's side; `null` for one the harness did not send. */
  readonly side: RenderedRole;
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
}

/** One message as the harness normalized it, with the rows behind it. */
interface Composed {
  readonly message: ComposedMessage;
  readonly rows: ReadonlySet<string>;
  readonly owner: boolean;
  readonly awaited: boolean;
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

// Two user contents meet with a newline on the earlier side where text touches text, so neither's opening changes.
function joinedAtSeam(a: readonly Originated[], b: readonly Originated[]): Originated[] {
  const last = a.at(-1);
  const first = b[0];
  if (
    last?.block.type === TEXT &&
    first?.block.type === TEXT &&
    typeof last.block.text === "string"
  ) {
    return [
      ...a.slice(0, -1),
      { ...last, block: { ...last.block, text: `${last.block.text}\n` } },
      ...b,
    ];
  }

  return [...a, ...b];
}

// Tool results go first in a user message, as the API wants them right after their calls.
function hoisted(blocks: readonly Originated[]): Originated[] {
  return [
    ...blocks.filter((entry) => entry.block.type === TOOL_RESULT),
    ...blocks.filter((entry) => entry.block.type !== TOOL_RESULT),
  ];
}

// The message `b` merged onto `a`, as the harness merges two adjacent user messages: the first row of the two
// names the message, the other's blocks name their own origin, the tool results go first, and a newline joins two
// texts at the seam where the pieces touched in the walk.
function mergedUser(a: Composed, b: Composed, seam: boolean): Composed {
  const named = a.owner ? a : b;
  const blocksOf = (item: Composed): Originated[] =>
    originated(item.message).map((entry) =>
      item === named ? entry : { ...entry, origin: entry.origin ?? item.message.origin },
    );
  const met = seam ? joinedAtSeam(blocksOf(a), blocksOf(b)) : [...blocksOf(a), ...blocksOf(b)];
  const blocks = hoisted(met);

  return {
    message: {
      role: "user",
      content: blocks.map((entry) => entry.block),
      origin: named.message.origin,
      blockOrigins: blocks.map((entry) => entry.origin),
    },
    rows: new Set([...a.rows, ...b.rows]),
    owner: a.owner || b.owner,
    awaited: b.owner ? b.awaited : a.awaited,
  };
}

function composedOf(item: Item, role: WireMessage["role"]): Composed {
  return {
    message: { role, content: item.blocks, origin: item.origin, blockOrigins: item.blockOrigins },
    rows: new Set(item.rows),
    owner: item.owner,
    awaited: item.awaited,
  };
}

function roleOf(item: Item): WireMessage["role"] {
  if (item.kind === "assistant") return "assistant";

  return item.side === "system" ? "system" : "user";
}

// A system-side piece reaches the model as text alone, so one with none (an image) claims nothing of the turn.
function sendsNothing(item: Item): boolean {
  if (item.kind !== "attachment") return false;
  if (item.side === null) return true;

  return item.side === "system" && !item.blocks.some((block) => typeof block.text === "string");
}

// The walk the harness makes over the reordered pieces: a user piece joins the user message right before it, an
// attachment the harness sends system-side stands between two user pieces, a response stands on its own.
function walked(items: readonly Item[]): Composed[] {
  const out: Composed[] = [];
  for (const item of items) {
    if (sendsNothing(item)) continue;

    const role = roleOf(item);
    const last = out.at(-1);
    if (role === "user" && last?.message.role === "user") {
      out[out.length - 1] = mergedUser(last, composedOf(item, role), true);
      continue;
    }

    out.push(composedOf(item, role));
  }

  return out;
}

// What the walk leaves as a run of user and system messages goes to the model as one user message, the pieces
// concatenated, and one system turn after it, which names the first piece that gave it a text.
function collapsed(walk: readonly Composed[]): Composed[] {
  const out: Composed[] = [];
  let users: Composed[] = [];
  let systems: Composed[] = [];
  const close = (): void => {
    const [firstUser, ...otherUsers] = users;
    if (firstUser !== undefined) {
      out.push(otherUsers.reduce((whole, item) => mergedUser(whole, item, false), firstUser));
    }
    const [firstSystem] = systems;
    if (firstSystem !== undefined) {
      const text = systems
        .flatMap((item) => item.message.content)
        .flatMap((block) => (typeof block.text === "string" ? [unwrapped(block.text)] : []))
        .join(SYSTEM_TURN_JOINER);
      out.push({
        message: {
          role: "system",
          content: [{ type: TEXT, text }],
          origin: firstSystem.message.origin,
          blockOrigins: [undefined],
        },
        rows: new Set(systems.flatMap((item) => [...item.rows])),
        owner: true,
        awaited: false,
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

function compose(items: readonly Item[]): Composed[] {
  return collapsed(walked(reordered(items)));
}

// The response the harness's resume gives a user turn it finds unanswered, before the turn that follows.
function syntheticResponse(): WireMessage {
  return { role: "assistant", content: [{ type: TEXT, text: NO_RESPONSE }] };
}

/**
 * The composition in progress: the pieces of the conversation in the chain order the harness reads them, a
 * compaction restarting the list with the summary and what the boundary preserved spliced at its anchor, then
 * composed as the harness normalizes them for the API.
 */
class Composer {
  readonly #blobs: Blobs;
  readonly #trajectory: TrajectoryWithSteps;
  #dropped: Composed[] = [];
  #items: Item[] = [];

  constructor(blobs: Blobs, trajectory: TrajectoryWithSteps) {
    this.#blobs = blobs;
    this.#trajectory = trajectory;
  }

  add(step: Step, index: number): void {
    const stepId = stepIdAt(this.#trajectory, index);
    switch (step.source) {
      case "user":
        this.#items.push(this.#item("user", null, step, stepId, true));
        return;
      case "agent":
        this.#addAgent(step, stepId);
        return;
      case "system":
        if (step.compaction === undefined) this.#addSystem(step, stepId);
        else this.#addCompaction(step, stepId);
        return;
    }
  }

  /** What the steps compose, with `turn` added as the harness adds it: the messages, every message seen on the way, and whether the history's tail awaited a response. */
  finish(turn: TurnItems | undefined): Composition {
    const history = compose(this.#items);
    // A prompt or tool result after the last response awaits one, whether or not a system turn follows it.
    const tail = history.slice(
      history.findLastIndex((item) => item.message.role === "assistant") + 1,
    );
    const awaited = tail.some((item) => item.message.role === "user" && item.awaited);
    const composed = turn === undefined ? history : compose(this.#withTurn(turn, awaited));

    return {
      messages: composed.map((item) => item.message),
      seen: [...this.#dropped, ...composed].map((item) => item.message),
      awaited,
    };
  }

  // The turn's pieces as the harness writes them: the text row, then its attachments; a prompt or tool result the
  // resume found unanswered gets the harness's own response before a user turn. The compaction prompt names no
  // message of its own: it is the turn's block of the message it joins.
  #withTurn(turn: TurnItems, awaited: boolean): Item[] {
    const attachments = turn.attachments.map(
      ({ side, blocks, origins }): Item => ({
        kind: "attachment",
        side,
        blocks,
        origin: origins[0] ?? { from: "turn" },
        blockOrigins: [...origins],
        owner: false,
        rows: [],
        awaited: false,
      }),
    );
    const text: Item = {
      kind: "user",
      side: null,
      blocks: [{ type: TEXT, text: turn.text }],
      origin: { from: "turn" },
      blockOrigins: [undefined],
      owner: turn.kind === "user",
      rows: [],
      awaited: turn.kind === "user",
    };
    const response: Item[] =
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
            },
          ]
        : [];

    return [...this.#items, ...response, text, ...attachments];
  }

  #item(
    kind: Item["kind"],
    side: RenderedRole,
    step: Step,
    stepId: number,
    awaited: boolean,
    blocks: readonly Block[] = blocksOf(step.content ?? [], this.#blobs),
  ): Item {
    const own: Origin = { from: "step", step: stepId };

    return {
      kind,
      side,
      blocks,
      origin: own,
      blockOrigins:
        kind === "attachment"
          ? blocks.map((_block, part): Origin => ({ from: "part", step: stepId, part }))
          : blocks.map(() => undefined),
      owner: kind !== "attachment",
      rows: rowUuids(step),
      awaited,
    };
  }

  #addAgent(step: Step, stepId: number): void {
    const blocks = responseBlocks(step, this.#blobs);
    const calls = blocks.flatMap((block) =>
      block.type === TOOL_USE && typeof block.id === "string" ? [block.id] : [],
    );
    this.#items.push({
      ...this.#item("assistant", null, step, stepId, false, blocks),
      origin: callsOrigin(stepId, calls, blocks.length - calls.length),
    });

    const answered = (step.actions ?? []).filter((action) => action.output !== undefined);
    if (answered.length === 0) return;

    const results = answered.map((action) => resultBlockOf(action, this.#blobs));
    this.#items.push({
      kind: "results",
      side: null,
      blocks: results,
      origin: callsOrigin(
        stepId,
        answered.map((action) => action.action_id),
        0,
      ),
      blockOrigins: results.map(() => undefined),
      owner: true,
      rows: answered.flatMap((action) => rowUuids(action)),
      awaited: true,
    });
  }

  // A user piece awaits a response only in the person's own voice: the harness's own text, and a meta row, which
  // is what a step from elsewhere becomes, its resume never answers; a reminder is an attachment on its row's side.
  #addSystem(step: Step, stepId: number): void {
    const content = step.content ?? [];
    const placement = placementOf(step);
    if (content.length === 0 || placement === null) return;

    if (placement === "message") {
      const blocks = blocksOf(content, this.#blobs);
      const awaited = blocks.some(
        (block) => typeof block.text === "string" && !isSyntheticText(block.text),
      );
      this.#items.push(this.#item("user", null, step, stepId, awaited && !isMetaRow(step), blocks));
      return;
    }

    this.#items.push(this.#item("attachment", placement, step, stepId, false));
  }

  // The list restarts with the summary; the rows the boundary preserved come back right after its anchor (the
  // summary, else before it), and the turn the harness had not answered yet after them.
  #addCompaction(step: Step, stepId: number): void {
    const { preserved, anchor } = compactMetadataOf(step);
    this.#dropped.push(...compose(this.#items));
    const lastAssistant = this.#items.findLastIndex((item) => item.kind === "assistant");
    const kept = this.#items.filter((item) => item.rows.some((uuid) => preserved.has(uuid)));
    const tail = this.#items.slice(lastAssistant + 1).filter((item) => !kept.includes(item));
    const summaryUuid = summaryRowUuid(step);
    const summary = step.compaction?.summary;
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

function rowUuids(owner: Step | Action): string[] {
  const kind = "action_id" in owner ? "action" : "step";
  const record = verbatimExtension(kind, owner)?.record as RowRecord | undefined;

  return (record?.entries ?? []).flatMap((entry) =>
    typeof entry.row.uuid === "string" ? [entry.row.uuid] : [],
  );
}

/** What a compaction's boundary names: the rows preserved after it and the row they are spliced after. */
interface CompactMetadata {
  readonly preserved: ReadonlySet<string>;
  readonly anchor: string | undefined;
}

function compactMetadataOf(step: Step): CompactMetadata {
  const record = verbatimExtension("step", step)?.record as RowRecord | undefined;
  const metadata = record?.entries[0]?.row.compactMetadata;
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
  const record = verbatimExtension("step", step)?.record as RowRecord | undefined;
  const uuid = record?.entries[1]?.row.uuid;

  return typeof uuid === "string" ? uuid : undefined;
}

// A step with no row of its own came from elsewhere, and the writer gives it a meta row, as it gives a summary.
function isMetaRow(step: Step): boolean {
  const record = verbatimExtension("step", step)?.record as RowRecord | undefined;
  const row = record?.entries[0]?.row;

  return row === undefined || row.isMeta === true || row.isCompactSummary === true;
}

function blocksOf(parts: readonly ContentPart[], blobs: Blobs): Block[] {
  const content = contentOfParts(parts, [], blobs);

  return typeof content === "string" ? [{ type: TEXT, text: content }] : [...content];
}

// The block as the harness sends it: its own stored block, content and all, where the record kept one.
function resultBlockOf(action: Action, blobs: Blobs): Block {
  const record = verbatimExtension("action", action)?.record as RowRecord | undefined;
  const row = record?.entries[0]?.row;
  const content = isJsonObject(row?.message) ? row.message.content : undefined;
  const template =
    Array.isArray(content) && isJsonObject(content[0]) ? (content[0] as Block) : undefined;

  return resultBlock(action, template, blobs);
}

// Text the harness wrote in the user's voice is a user message of its own, and so is a step from elsewhere, which
// the writer stores as a meta row; a reminder rides in the user's message or in the system turn, as its row says.
function placementOf(step: Step): "message" | RenderedRole {
  const record = verbatimExtension("step", step)?.record as RowRecord | undefined;
  const row = record?.entries[0]?.row;
  if (row === undefined || row.type === "user") return "message";

  const role = row.renderedRole;

  return role === "user" || role === "system" ? role : null;
}

/** What a trajectory's steps compose: the messages, every message seen on the way, the dropped ones first, and whether the last message is a user turn the harness would answer before taking another. */
export interface Composition {
  readonly messages: readonly ComposedMessage[];
  readonly seen: readonly ComposedMessage[];
  readonly awaited: boolean;
}

/** The messages a trajectory's steps compose, `turn` added as the harness adds a turn when one is given. */
export function composeMessages(
  trajectory: TrajectoryWithSteps,
  blobs: Blobs,
  turn?: TurnItems,
): Composition {
  const composer = new Composer(blobs, trajectory);
  for (const [index, step] of trajectory.steps.entries()) composer.add(step, index);

  return composer.finish(turn);
}

function rowsBehind(step: Step): {
  readonly rows: readonly StoreRow[];
  readonly actions: readonly StoreRow[];
} {
  const record = verbatimExtension("step", step)?.record as RowRecord | undefined;
  const rows = (record?.entries ?? []).flatMap((entry) => entry.before);
  const actions = (step.actions ?? []).flatMap((action) => {
    const own = verbatimExtension("action", action)?.record as RowRecord | undefined;

    return (own?.entries ?? []).flatMap((entry) => entry.before);
  });

  return { rows, actions };
}

/** The harness's request index carried by a trajectory read from this store; empty for any other. */
export function requestIndexOf(trajectory: TrajectoryWithSteps): RequestIndex {
  const requests: ApiRequestRow[] = [];
  const shapes = new Map<string, ApiRequestShapeRow>();
  const take = (row: StoreRow): void => {
    if (row.type === "api-request") {
      requests.push(row as ApiRequestRow);
    } else if (row.type === "api-request-shape") {
      shapes.set((row as ApiRequestShapeRow).shapeHash, row as ApiRequestShapeRow);
    }
  };
  for (const step of trajectory.steps) {
    const behind = rowsBehind(step);
    for (const row of behind.rows) take(row);
    for (const row of behind.actions) take(row);
  }
  const record = verbatimExtension("trajectory", trajectory.trajectory)?.record as
    | TrajectoryRecord
    | undefined;
  for (const row of record?.after ?? []) take(row);

  return { requests, shapes };
}
