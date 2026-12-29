// The wire messages Claude Code sends for a conversation, composed from ATIF steps by the rules the probe showed:
// the user's text and the harness's user-side reminders in one message, the system-side blocks as a system turn
// after it, one assistant message per model response, the results of one response's calls as one user message,
// and after a compaction the summary with what the harness preserved. Each message names the step it renders, and
// a reminder another step holds names that step and part. A trajectory that came from this store also carries the
// harness's own request index, read here for the system blocks and tools its last request named.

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
import { contentOfParts, responseBlocks } from "../store/parts.ts";
import { unwrapped } from "./blocks.ts";

const TEXT = "text";
const TOOL_RESULT = "tool_result";
const TOOL_USE = "tool_use";
const SYSTEM_TURN_JOINER = "\n\n";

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

/** The system turn being gathered: the step that opened it, and its texts so far, never none. */
interface PendingSystemTurn {
  readonly step: number;
  readonly texts: [string, ...string[]];
}

/** A block with the origin it carries of its own. */
interface OriginatedBlock {
  readonly block: Block;
  readonly origin: Origin;
}

/** The harness's user-side blocks gathered since the last user message, never none, and the store rows behind them. */
interface PendingUser {
  readonly blocks: readonly [OriginatedBlock, ...OriginatedBlock[]];
  readonly rows: readonly string[];
}

/** A message with the uuids of the store rows behind it, which a compaction's preserved list names. */
interface Composed {
  readonly message: ComposedMessage;
  readonly origins: ReadonlySet<string>;
}

/** A message of the step with `origin`, no block with an origin of its own. */
function composed(
  role: WireMessage["role"],
  content: readonly Block[],
  origin: Origin,
): ComposedMessage {
  return { role, content, origin, blockOrigins: content.map(() => undefined) };
}

/**
 * The composition in progress. A user step opens a user message; the harness's user-side reminders that follow join
 * it, its system-side blocks become one system turn after it. A compaction restarts the list with the summary, and
 * what the harness preserved or had not answered yet comes back after the turn that follows the summary row.
 */
class Composer {
  readonly #blobs: Blobs;
  readonly #trajectory: TrajectoryWithSteps;
  #dropped: Composed[] = [];
  #composed: Composed[] = [];
  #pendingUser: PendingUser | undefined;
  #systemTurn: PendingSystemTurn | undefined;
  #lastUserIndex: number | undefined;
  #carried: Composed[] = [];
  #summaryLine: number | undefined;

  constructor(blobs: Blobs, trajectory: TrajectoryWithSteps) {
    this.#blobs = blobs;
    this.#trajectory = trajectory;
  }

  get messages(): ComposedMessage[] {
    return this.#composed.map((item) => item.message);
  }

  /** Every message composed, the ones a compaction dropped first: what the writer's request index names by hash. */
  get seen(): ComposedMessage[] {
    return [...this.#dropped, ...this.#composed].map((item) => item.message);
  }

  add(step: Step, index: number): void {
    const stepId = stepIdAt(this.#trajectory, index);
    switch (step.source) {
      case "user":
        this.#addUser(step, stepId);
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

  finish(): ComposedMessage[] {
    this.#flush();
    this.#release();

    return this.messages;
  }

  // Closes the pending reminders and system turn.
  #flush(): void {
    const last =
      this.#lastUserIndex === undefined ? undefined : this.#composed[this.#lastUserIndex];
    const pending = this.#pendingUser;
    if (pending !== undefined && last !== undefined && this.#lastUserIndex !== undefined) {
      this.#composed[this.#lastUserIndex] = {
        message: {
          ...last.message,
          content: [...pending.blocks.map(({ block }) => block), ...last.message.content],
          blockOrigins: [
            ...pending.blocks.map(({ origin }) => origin),
            ...last.message.blockOrigins,
          ],
        },
        origins: new Set([...last.origins, ...pending.rows]),
      };
      this.#pendingUser = undefined;
    }

    // One system turn joins the texts of every system-side step since the last user message; one origin names
    // one step, so the turn names the first of them.
    const turn = this.#systemTurn;
    if (turn !== undefined) {
      this.#push(
        composed("system", [{ type: TEXT, text: turn.texts.join(SYSTEM_TURN_JOINER) }], {
          from: "step",
          step: turn.step,
        }),
        [],
      );
      this.#systemTurn = undefined;
    }
  }

  // What a compaction carried over comes back once the turn around the summary row is closed.
  #release(): void {
    this.#composed.push(...this.#carried);
    this.#carried = [];
    this.#summaryLine = undefined;
  }

  #open(): void {
    this.#flush();
    this.#release();
  }

  #push(message: ComposedMessage, origins: readonly string[]): void {
    this.#composed.push({ message, origins: new Set(origins) });
  }

  #pushUser(message: ComposedMessage, origins: readonly string[]): void {
    this.#lastUserIndex = this.#composed.length;
    this.#push(message, origins);
  }

  #addUser(step: Step, stepId: number): void {
    this.#open();
    const origin: Origin = { from: "step", step: stepId };
    this.#pushUser(
      composed("user", blocksOf(step.content ?? [], this.#blobs), origin),
      rowUuids(step),
    );
  }

  #addAgent(step: Step, stepId: number): void {
    this.#open();
    const actions = step.actions ?? [];
    const blocks = responseBlocks(step, this.#blobs);
    const calls = blocks.flatMap((block) =>
      block.type === TOOL_USE && typeof block.id === "string" ? [block.id] : [],
    );
    const origin = callsOrigin(stepId, calls, blocks.length - calls.length);
    this.#push(composed("assistant", blocks, origin), rowUuids(step));

    const answered = actions.filter((action) => action.output !== undefined);
    if (answered.length === 0) return;

    this.#pushUser(
      composed(
        "user",
        answered.map((action) => resultBlockOf(action, this.#blobs)),
        callsOrigin(
          stepId,
          answered.map((action) => action.action_id),
          0,
        ),
      ),
      answered.flatMap((action) => rowUuids(action)),
    );
  }

  #addSystem(step: Step, stepId: number): void {
    const content = step.content ?? [];
    const placement = placementOf(step);
    if (content.length === 0 || placement === null) return;

    const line = lineOf(step);
    if (this.#summaryLine !== undefined && line !== undefined && line > this.#summaryLine) {
      this.#flush();
      this.#release();
    }

    const blocks = blocksOf(content, this.#blobs);
    if (placement === "message") {
      this.#open();
      this.#pushUser(composed("user", blocks, { from: "step", step: stepId }), rowUuids(step));
      return;
    }

    if (placement === "user") {
      const [first, ...rest] = blocks.map(
        (block, part): OriginatedBlock => ({ block, origin: { from: "part", step: stepId, part } }),
      );
      if (first === undefined) return;

      const gathered = this.#pendingUser;
      this.#pendingUser = {
        blocks: gathered === undefined ? [first, ...rest] : [...gathered.blocks, first, ...rest],
        rows: [...(gathered?.rows ?? []), ...rowUuids(step)],
      };
      return;
    }

    // The turn opens on the first step that gives it a text; a step with none (an image) claims nothing.
    const texts = blocks.flatMap((block) =>
      typeof block.text === "string" ? [unwrapped(block.text)] : [],
    );
    const [first, ...rest] = texts;
    if (first === undefined) return;
    if (this.#systemTurn === undefined) {
      this.#systemTurn = { step: stepId, texts: [first, ...rest] };
      return;
    }

    this.#systemTurn.texts.push(first, ...rest);
  }

  // The list restarts with the summary; the rows the harness preserved verbatim and the turn it had not answered
  // yet come back after the summary's own turn, as its next request showed.
  #addCompaction(step: Step, stepId: number): void {
    this.#open();
    const preserved = preservedUuids(step);
    const lastAssistant = this.#composed.findLastIndex((item) => item.message.role === "assistant");
    const tail = this.#composed.slice(lastAssistant + 1);
    const kept = this.#composed
      .slice(0, lastAssistant + 1)
      .filter((item) => [...item.origins].some((uuid) => preserved.has(uuid)));
    this.#dropped.push(...this.#composed);
    this.#composed = [];
    this.#lastUserIndex = undefined;
    this.#carried = [...kept, ...tail];
    const record = verbatimExtension("step", step)?.record as RowRecord | undefined;
    this.#summaryLine = record?.entries[1]?.line;

    const summary = step.compaction?.summary;
    if (summary === undefined) return;

    this.#pushUser(
      composed("user", [{ type: TEXT, text: summary }], { from: "step", step: stepId }),
      rowUuids(step),
    );
  }
}

function rowUuids(owner: Step | Action): string[] {
  const kind = "action_id" in owner ? "action" : "step";
  const record = verbatimExtension(kind, owner)?.record as RowRecord | undefined;

  return (record?.entries ?? []).flatMap((entry) =>
    typeof entry.row.uuid === "string" ? [entry.row.uuid] : [],
  );
}

function lineOf(step: Step): number | undefined {
  const record = verbatimExtension("step", step)?.record as RowRecord | undefined;

  return record?.entries[0]?.line;
}

function preservedUuids(step: Step): Set<string> {
  const record = verbatimExtension("step", step)?.record as RowRecord | undefined;
  const metadata = record?.entries[0]?.row.compactMetadata;
  const preserved = isJsonObject(metadata) ? metadata.preservedMessages : undefined;
  const uuids = isJsonObject(preserved) ? preserved.uuids : undefined;

  return new Set(
    Array.isArray(uuids) ? uuids.filter((uuid): uuid is string => typeof uuid === "string") : [],
  );
}

function blocksOf(parts: readonly ContentPart[], blobs: Blobs): Block[] {
  const content = contentOfParts(parts, [], blobs);

  return typeof content === "string" ? [{ type: TEXT, text: content }] : [...content];
}

function resultBlockOf(action: Action, blobs: Blobs): Block {
  const content = contentOfParts(action.output ?? [], [], blobs);

  return {
    type: TOOL_RESULT,
    tool_use_id: action.action_id,
    content,
    ...(action.errored === true ? { is_error: true } : {}),
  };
}

// Text the harness wrote in the user's voice is a user message of its own; a reminder rides in the user's message
// or in the system turn, as its row says. A step from elsewhere carries injected parts the harness will not resend.
function placementOf(step: Step): "message" | RenderedRole {
  const record = verbatimExtension("step", step)?.record as RowRecord | undefined;
  const row = record?.entries[0]?.row;
  if (row === undefined) return null;
  if (row.type === "user") return "message";

  const role = row.renderedRole;

  return role === "user" || role === "system" ? role : null;
}

/** What a trajectory's steps compose: the messages, and every message seen on the way, the dropped ones first. */
export interface Composition {
  readonly messages: readonly ComposedMessage[];
  readonly seen: readonly ComposedMessage[];
}

/** The messages a trajectory's steps compose. */
export function composeMessages(trajectory: TrajectoryWithSteps, blobs: Blobs): Composition {
  const composer = new Composer(blobs, trajectory);
  for (const [index, step] of trajectory.steps.entries()) composer.add(step, index);

  const messages = composer.finish();

  return { messages, seen: composer.seen };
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
