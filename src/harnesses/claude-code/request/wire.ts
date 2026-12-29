// The wire messages Claude Code sends for a conversation, composed from ATIF steps by the rules the probe showed:
// the user's text and the harness's user-side reminders in one message, the system-side blocks as a system turn
// after it, one assistant message per model response, the results of one response's calls as one user message,
// and after a compaction the summary with what the harness preserved. A trajectory that came from this store also
// carries the harness's own request index, which names each sent message by hash; the composition is hashed the
// same way so the index resolves against it and the two are checked to agree.

import type { Blobs } from "../../../atif/document/blobs.ts";
import type {
  Action,
  ContentPart,
  Step,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import { verbatimExtension } from "../../../atif/document/records.ts";
import { isJsonObject } from "../../../shared/json.ts";
import type {
  ApiRequestBlobRow,
  ApiRequestRow,
  ApiRequestShapeRow,
  Block,
  RenderedRole,
  RowRecord,
  StoreRow,
  TrajectoryRecord,
} from "../harness/records.ts";
import { messageHash } from "../store/hash.ts";
import { contentOfParts, responseBlocks } from "../store/parts.ts";
import { unwrapped } from "./blocks.ts";

const TEXT = "text";
const TOOL_RESULT = "tool_result";
const SYSTEM_TURN_JOINER = "\n\n";

/** One message as the Messages API takes it; `role` may be `system` under the beta the harness sends with. */
export interface WireMessage {
  readonly role: "user" | "assistant" | "system";
  readonly content: readonly Block[];
}

/** The harness's request index as a trajectory carries it: every request, shape, and blob row, in file order. */
export interface RequestIndex {
  readonly requests: readonly ApiRequestRow[];
  readonly shapes: ReadonlyMap<string, ApiRequestShapeRow>;
  readonly blobs: ReadonlyMap<string, ApiRequestBlobRow>;
  /** The step each request row preceded: the response it produced. */
  readonly stepOf: ReadonlyMap<string, number>;
}

/** A message with the uuids of the store rows behind it, which a compaction's preserved list names. */
interface Composed {
  readonly message: WireMessage;
  readonly origins: ReadonlySet<string>;
}

/**
 * The composition in progress. A user step opens a user message; the harness's user-side reminders that follow join
 * it, its system-side blocks become one system turn after it. A compaction restarts the list with the summary, and
 * what the harness preserved or had not answered yet comes back after the turn that follows the summary row.
 */
class Composer {
  readonly countBefore = new Map<number, number>();
  readonly #blobs: Blobs;
  #dropped: Composed[] = [];
  #composed: Composed[] = [];
  #userParts: Block[] = [];
  #userOrigins: string[] = [];
  #systemTexts: string[] = [];
  #lastUserIndex: number | undefined;
  #carried: Composed[] = [];
  #summaryLine: number | undefined;

  constructor(blobs: Blobs) {
    this.#blobs = blobs;
  }

  get messages(): WireMessage[] {
    return this.#composed.map((item) => item.message);
  }

  /** Every message composed, the ones a compaction dropped first: what the request index names by hash. */
  get seen(): WireMessage[] {
    return [...this.#dropped, ...this.#composed].map((item) => item.message);
  }

  add(step: Step, index: number): void {
    switch (step.source) {
      case "user":
        this.#addUser(step, index);
        return;
      case "agent":
        this.#addAgent(step, index);
        return;
      case "system":
        if (step.compaction === undefined) this.#addSystem(step, index);
        else this.#addCompaction(step, index);
        return;
    }
  }

  finish(): WireMessage[] {
    this.#flush();
    this.#release();

    return this.messages;
  }

  // Closes the pending reminders and system turn; the count a step records comes after this.
  #flush(): void {
    const last =
      this.#lastUserIndex === undefined ? undefined : this.#composed[this.#lastUserIndex];
    if (this.#userParts.length > 0 && last !== undefined && this.#lastUserIndex !== undefined) {
      this.#composed[this.#lastUserIndex] = {
        message: { ...last.message, content: [...this.#userParts, ...last.message.content] },
        origins: new Set([...last.origins, ...this.#userOrigins]),
      };
      this.#userParts = [];
      this.#userOrigins = [];
    }

    if (this.#systemTexts.length > 0) {
      this.#push(
        {
          role: "system",
          content: [{ type: TEXT, text: this.#systemTexts.join(SYSTEM_TURN_JOINER) }],
        },
        [],
      );
      this.#systemTexts = [];
    }
  }

  // What a compaction carried over comes back once the turn around the summary row is closed.
  #release(): void {
    this.#composed.push(...this.#carried);
    this.#carried = [];
    this.#summaryLine = undefined;
  }

  #open(index: number): void {
    this.#flush();
    this.#release();
    this.countBefore.set(index, this.#composed.length);
  }

  #push(message: WireMessage, origins: readonly string[]): void {
    this.#composed.push({ message, origins: new Set(origins) });
  }

  #pushUser(message: WireMessage, origins: readonly string[]): void {
    this.#lastUserIndex = this.#composed.length;
    this.#push(message, origins);
  }

  #addUser(step: Step, index: number): void {
    this.#open(index);
    this.#pushUser(
      { role: "user", content: blocksOf(step.content ?? [], this.#blobs) },
      rowUuids(step),
    );
  }

  #addAgent(step: Step, index: number): void {
    this.#open(index);
    const actions = step.actions ?? [];
    this.#push({ role: "assistant", content: responseBlocks(step, this.#blobs) }, rowUuids(step));

    const answered = actions.filter((action) => action.output !== undefined);
    if (answered.length === 0) return;

    this.#pushUser(
      { role: "user", content: answered.map((action) => resultBlockOf(action, this.#blobs)) },
      answered.flatMap((action) => rowUuids(action)),
    );
  }

  #addSystem(step: Step, index: number): void {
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
      this.#open(index);
      this.#pushUser({ role: "user", content: blocks }, rowUuids(step));
      return;
    }

    if (placement === "user") {
      this.#userParts.push(...blocks);
      this.#userOrigins.push(...rowUuids(step));
      return;
    }

    for (const block of blocks) {
      if (typeof block.text === "string") this.#systemTexts.push(unwrapped(block.text));
    }
  }

  // The list restarts with the summary; the rows the harness preserved verbatim and the turn it had not answered
  // yet come back after the summary's own turn, as its next request showed.
  #addCompaction(step: Step, index: number): void {
    this.#open(index);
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

    this.#pushUser({ role: "user", content: [{ type: TEXT, text: summary }] }, rowUuids(step));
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

/** What a trajectory's steps compose: the messages, every message seen on the way, and the count before each step. */
export interface Composition {
  readonly messages: readonly WireMessage[];
  readonly seen: readonly WireMessage[];
  readonly countBefore: ReadonlyMap<number, number>;
}

/** The messages a trajectory's steps compose. */
export function composeMessages(trajectory: TrajectoryWithSteps, blobs: Blobs): Composition {
  const composer = new Composer(blobs);
  for (const [index, step] of trajectory.steps.entries()) composer.add(step, index);

  const messages = composer.finish();

  return { messages, seen: composer.seen, countBefore: composer.countBefore };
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
  const blobs = new Map<string, ApiRequestBlobRow>();
  const stepOf = new Map<string, number>();
  const take = (row: StoreRow, step: number): void => {
    if (row.type === "api-request") {
      requests.push(row as ApiRequestRow);
      stepOf.set((row as ApiRequestRow).id, step);
    } else if (row.type === "api-request-shape") {
      shapes.set((row as ApiRequestShapeRow).shapeHash, row as ApiRequestShapeRow);
    } else if (row.type === "api-request-blob") {
      blobs.set((row as ApiRequestBlobRow).hash, row as ApiRequestBlobRow);
    }
  };
  trajectory.steps.forEach((step, index) => {
    const behind = rowsBehind(step);
    for (const row of behind.rows) take(row, index);
    for (const row of behind.actions) take(row, index + 1);
  });
  const record = verbatimExtension("trajectory", trajectory.trajectory)?.record as
    | TrajectoryRecord
    | undefined;
  for (const row of record?.after ?? []) take(row, trajectory.steps.length);

  return { requests, shapes, blobs, stepOf };
}

function baseOf(request: ApiRequestRow, index: RequestIndex): ApiRequestRow {
  const base = index.requests.find((candidate) => candidate.id === request.base);
  if (base === undefined)
    throw new Error(`request ${request.id} names base ${request.base} that is not indexed`);

  return base;
}

/**
 * The messages one indexed request sent, resolved through its base chain against the composed messages; undefined
 * when a hash names a message the composition does not reproduce, which is an edited conversation.
 *
 * @throws {Error} a base request is missing from the index
 */
export function reassemble(
  request: ApiRequestRow,
  index: RequestIndex,
  composed: ReadonlyMap<string, WireMessage>,
): WireMessage[] | undefined {
  const base =
    request.base === undefined
      ? []
      : reassemble(baseOf(request, index), index, composed)?.slice(0, request.keep);
  if (base === undefined) return undefined;

  const tail: WireMessage[] = [];
  for (const hash of request.tail) {
    const message = composed.get(hash);
    if (message === undefined) return undefined;

    tail.push(message);
  }

  return [...base, ...tail];
}

/** The composed messages keyed by the hash the harness would give them. */
export function byHash(messages: readonly WireMessage[]): Map<string, WireMessage> {
  return new Map(messages.map((message) => [messageHash(message), message]));
}
