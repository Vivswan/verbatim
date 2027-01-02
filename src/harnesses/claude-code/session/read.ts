// One Claude Code session file into an ATIF document with nothing dropped. Each chain row of the chain the harness
// resumes (store/chain.ts) becomes a step, except that the rows of one model response fold into one agent step and
// a tool result folds into the action it answers (the blocks a result row holds after its results are the turn
// after it); the side rows between chain rows, and the chain rows off that chain, ride on the entry of the chain
// row that followed them, and the rows that trail the last one ride on the trajectory. Sidechain files beside the
// session become sibling trajectories. The session is given as a stream (the contract's SessionStream): each file
// is read twice, a row at a time, the first pass indexing the chain (store/chain.ts) and reading the file's
// identities, the second building the steps and giving each away once no later row can change it (the index's
// settle lines), the trajectory's header when its rows end. What stays in memory while a file streams is its
// steps not yet settled, the side rows waiting for the next chain row, and the bytes its images name; the whole
// document only where a caller folds the stream.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { omit } from "es-toolkit";
import {
  type Action,
  ATIF_SCHEMA_VERSION,
  type ContentPart,
  type EnvironmentDefinition,
  type Extensions,
  type OutputContentPart,
  type SessionRecord,
  type Sha256Urn,
  type Step,
  type StepMetrics,
  type StreamedTrajectory,
  type ToolDefinition,
  type Trajectory,
  VERBATIM_EXTENSION_NAMESPACE,
  verbatimExtension,
} from "../../../atif/document/records.ts";
import { endAfter } from "../../../atif/v2/hydrate.ts";
import { isFileSync } from "../../../shared/fs.ts";
import { isJsonObject, type JsonObject } from "../../../shared/json.ts";
import type {
  SessionDocument,
  SessionStream,
  SessionTail,
} from "../../contract/records/records.ts";
import { sessionDocumentOf } from "../../contract/records/stream.ts";
import { stopReasonOf } from "../harness/end-state.ts";
import {
  ANTHROPIC_PROVIDER,
  type ApiRequestShapeRow,
  type AssistantRow,
  type Attachment,
  type AttachmentRow,
  type Block,
  COMPACT_BOUNDARY,
  COMPACT_SUMMARY_KIND,
  HARNESS_NAME,
  isChainRow,
  isSyntheticRow,
  META_KIND,
  type NamespaceKey,
  type Row,
  type RowEntry,
  type RowRecord,
  type RowTail,
  SESSION_FILE_SUFFIX,
  type StoreRow,
  SUBAGENT_META_SUFFIX,
  SUBAGENTS_DIR,
  type SubagentMeta,
  SYNTHETIC_KIND,
  type SystemRow,
  type TrajectoryRecord,
  type UserRow,
} from "../harness/records.ts";

import { ChainIndex, claimsCall } from "../store/chain.ts";
import { resultDigest } from "../store/hash.ts";
import {
  fragmentFormsOf,
  headResultsOf,
  identityOf,
  partsOfContent,
  type ReadPart,
} from "../store/parts.ts";
import { type Line, readJson, readRows, StoreError, type Where, whereOf } from "../store/rows.ts";
import { faultOf } from "../store/schema.ts";
import { countsOf } from "./counts.ts";
import { locate, toolResultsDir } from "./locate.ts";
import { CUT_TOOL, persistedPathOf } from "./output-cut.ts";

const SUBAGENT_REASON = "subagent";

/**
 * Where a trajectory's rows came from and what it is to the document; `version` is the one the file's rows say
 * they were written by (the first chain row's), a sidechain file with no chain row taking the session's.
 */
interface Source {
  readonly file: string;
  readonly path: string;
  /** The folder of the session's persisted outputs (toolResultsDir), the main file's for a sidechain too. */
  readonly persisted: string;
  readonly sessionId: string;
  readonly trajectoryId: string;
  readonly version: string;
  readonly parent?: {
    readonly actionId: string | undefined;
    readonly stepId: number | undefined;
    readonly meta: SubagentMeta | undefined;
  };
}

/**
 * A tool result waiting to join its action; `entry` is its row, kept on the row's first result alone; `line` is the
 * row's, by which a second result for the call shows as the same row's or a later row's.
 */
interface ResultDraft {
  readonly entry?: RowEntry;
  readonly line: number;
  readonly output: readonly OutputContentPart[];
  readonly errored: boolean;
  readonly time: string;
}

/** What the step takes from a response row: its block index, and the response fields the row with the highest index gives the step. */
interface ResponseRow {
  readonly index: number;
  readonly messageId: string;
  readonly model: string;
  readonly stopReason: string | null;
  readonly usage: JsonObject;
}

/** One model response as its rows arrive: each row's parts by its block index, results by call id. */
interface AgentDraft {
  readonly kind: "agent";
  /** The line after which no later row changes the draft (ChainIndex.settledLines), when it is given away. */
  readonly settledAt: number;
  /** The draft's place among the drafts, by which the last draft making a call is told. */
  readonly position: number;
  /** The first row's timestamp, the step's start. */
  readonly start: string;
  readonly entries: RowEntry[];
  readonly runs: Map<number, readonly ReadPart[]>;
  readonly results: Map<string, ResultDraft>;
  /** The row with the highest block index so far: the one that saw the response end. */
  last: ResponseRow;
  end: string;
}

/** A step that needs no folding; a compaction's waits for its summary until its settle line. */
interface StepDraft {
  readonly kind: "step";
  readonly settledAt: number;
  readonly step: Step;
}

type Draft = AgentDraft | StepDraft;

/**
 * What a file leaves when its rows end: the steps still held, the bytes the parts named, what trailed the last
 * chain row, and the trajectory header's parts, among them the first step's start, the end derived step by step,
 * and how many steps the file gave.
 */
interface Built {
  readonly steps: readonly Step[];
  readonly blobs: ReadonlyMap<Sha256Urn, Uint8Array>;
  readonly after: readonly StoreRow[];
  readonly shape: ApiRequestShapeRow | undefined;
  readonly environment: Attachment | undefined;
  readonly model: string | undefined;
  readonly cwd: string | undefined;
  readonly start: string | undefined;
  readonly end: string | undefined;
  readonly count: number;
}

// A user row's content is the step's; a response row keeps the identity of each block it held (one in the measured
// store), a call's id among them, so the writer can tell which recorded row stood for which block when the blocks
// change: it matches a row by its first block's identity (store/retained.ts recordedBlocks).
function withoutContent(row: UserRow | AssistantRow): StoreRow {
  if (row.type === "user") return { ...row, message: omit(row.message, ["content"]) };

  return { ...row, message: { ...row.message, content: row.message.content.map(identityOf) } };
}

// An attachment row keeps its fragments' form alone, strings or blocks of which kinds, so the writer can tell
// which form the step's parts go back in while the parts hold the text.
function withoutFragments(row: AttachmentRow): StoreRow {
  if (row.rendered === undefined) return row;

  return { ...row, rendered: fragmentFormsOf(row.rendered) };
}

// A result row keeps its results less their content and its other blocks as their identities, and the row writes
// back whole (GAPS several-block-result-row). An empty list stays as a result's content, since the writer and the
// composer spell an empty output as the file did: the list where the block had one, no content where it had none.
// A persisted block's text stays too (`kept`): the file's name in it is the harness's own draw, which the writer
// keeps for each result of the row (GAPS persisted-name) and could take from nowhere else.
function withoutResultContent(
  row: UserRow,
  results: readonly Block[],
  kept: ReadonlySet<Block>,
  rest: readonly Block[],
): StoreRow {
  const emptied = (block: Block): Block =>
    kept.has(block) || (Array.isArray(block.content) && block.content.length === 0)
      ? block
      : (omit(block, ["content"]) as Block);
  const content = [...results.map(emptied), ...rest.map(identityOf)];

  return { ...row, message: { ...row.message, content } };
}

/** A key the reader writes under its namespace on a step or an action, with its payload. */
type StepPayload = Partial<Record<NamespaceKey<"step">, unknown>>;

// The payload is JSON by construction, parsed from the file; the store's own row shapes carry an open index.
function recordExtension(record: RowRecord): Extensions {
  const payload: StepPayload = { record };

  return { [VERBATIM_EXTENSION_NAMESPACE]: payload as JsonObject };
}

// The turn read from the blocks after a result row's results names the row, whose record the first result keeps,
// so a boundary preserving the row preserves the turn and the writer's references to the row reach the turn's
// row too (store/retained.ts tailOf).
function tailExtension(row: UserRow): Extensions {
  const tail: RowTail = { row: row.uuid };
  const payload: StepPayload = { tail };

  return { [VERBATIM_EXTENSION_NAMESPACE]: payload as JsonObject };
}

function recordOf(step: Step): RowRecord {
  return verbatimExtension("step", step)?.record as unknown as RowRecord;
}

// The row's counts as countsOf reads them (the output including the thinking tokens), with the response's id.
function metricsOf(last: ResponseRow): StepMetrics {
  return { ...countsOf(last.usage), response_id: last.messageId };
}

function responseRowOf(row: AssistantRow): ResponseRow {
  return {
    index: row.apiBlockIndex ?? 0,
    messageId: row.message.id,
    model: row.message.model,
    stopReason: row.message.stop_reason,
    usage: row.message.usage,
  };
}

function actionOf(read: ReadPart, result: ResultDraft | undefined): Action | undefined {
  if (read.action === undefined) return undefined;
  if (result === undefined) return read.action;

  return {
    ...read.action,
    ...(result.errored ? { errored: true } : {}),
    output: result.output,
    end_time: result.time,
    ...(result.entry === undefined
      ? {}
      : { extensions: recordExtension({ entries: [result.entry] }) }),
  };
}

function stepOfAgent(draft: AgentDraft): Step {
  const indices = [...draft.runs.keys()].sort((a, b) => a - b);
  const content: ContentPart[] = [];
  const actions: Action[] = [];
  for (const read of indices.flatMap((index) => draft.runs.get(index) ?? [])) {
    content.push(read.part);
    const action = actionOf(read, draft.results.get(read.action?.action_id ?? ""));
    if (action !== undefined) actions.push(action);
  }

  const { last } = draft;

  return {
    source: "agent",
    start_time: draft.start,
    end_time: draft.end,
    model: { name: last.model },
    ...(last.stopReason === null
      ? {}
      : { stop_reason: stopReasonOf(last.stopReason, actions.length > 0) }),
    metrics: metricsOf(last),
    content,
    ...(actions.length === 0 ? {} : { actions }),
    extensions: recordExtension({ entries: draft.entries }),
  };
}

/**
 * Folds a file's rows into steps, in file order, and gives each step away once the file's rows past it can no
 * longer change it; `dead` names the lines of the chain rows off the chain (ChainIndex.deadLines), which ride like
 * side rows, and `settled` the line each step on it settles at (ChainIndex.settledLines).
 */
class Builder {
  readonly #file: string;
  readonly #persisted: string;
  readonly #dead: ReadonlySet<number>;
  readonly #settled: ReadonlyMap<number, number>;
  readonly #drafts: Draft[] = [];
  /** A response's draft by its message id, and the last draft making a call by the call's id, both for the drafts still held. */
  readonly #byMessage = new Map<string, AgentDraft>();
  readonly #byCall = new Map<string, AgentDraft>();
  readonly #blobs = new Map<Sha256Urn, Uint8Array>();
  #pending: StoreRow[] = [];
  #shape: ApiRequestShapeRow | undefined;
  #environment: Attachment | undefined;
  #model: string | undefined;
  #cwd: string | undefined;
  #start: string | undefined;
  #end: string | undefined;
  #count = 0;
  #opened = 0;

  constructor(
    file: string,
    persisted: string,
    dead: ReadonlySet<number>,
    settled: ReadonlyMap<number, number>,
  ) {
    this.#file = file;
    this.#persisted = persisted;
    this.#dead = dead;
    this.#settled = settled;
  }

  /** Takes the row at `line` and gives back the steps it settles, in file order. */
  add({ row, line }: Line): Step[] {
    if (!isChainRow(row) || this.#dead.has(line)) {
      this.#carry(row);
      return [];
    }

    this.#cwd ??= row.cwd;
    switch (row.type) {
      case "user":
        this.#addUser(row, line);
        break;
      case "assistant":
        this.#addAssistant(row, line);
        break;
      case "system":
        this.#addSystem(row, line);
        break;
      case "attachment":
        this.#addAttachment(row, line);
        break;
    }

    const given: Step[] = [];
    while (this.#drafts[0] !== undefined && this.#drafts[0].settledAt <= line) {
      given.push(this.#given(this.#drafts.shift() as Draft));
    }

    return given;
  }

  /** The steps still held once the rows end, and the header's parts. */
  finish(): Built {
    return {
      steps: this.#drafts.splice(0).map((draft) => this.#given(draft)),
      blobs: this.#blobs,
      after: this.#pending,
      shape: this.#shape,
      environment: this.#environment,
      model: this.#model,
      cwd: this.#cwd,
      start: this.#start,
      end: this.#end,
      count: this.#count,
    };
  }

  // The draft as its step, the lookups to it dropped, the header's running parts moved on.
  #given(draft: Draft): Step {
    if (draft.kind === "agent") {
      this.#byMessage.delete(draft.last.messageId);
      for (const [id, holder] of this.#byCall) {
        if (holder === draft) this.#byCall.delete(id);
      }
    }
    const step = draft.kind === "step" ? draft.step : stepOfAgent(draft);
    this.#start ??= step.start_time;
    this.#end = endAfter(this.#end, step);
    this.#count += 1;

    return step;
  }

  // A side row, or a chain row off the chain, rides on the next chain row's entry as the file holds it.
  #carry(row: Row): void {
    if (row.type === "api-request-shape") this.#shape = row;

    this.#pending.push(row);
  }

  #entry(row: StoreRow, line: number): RowEntry {
    const before = this.#pending;
    this.#pending = [];

    return { line, before, row };
  }

  // A step from the row at `line`, settled at its own line, or, for a compaction, where its wait for a summary ends.
  #pushStep(step: Step, line: number): void {
    this.#drafts.push({ kind: "step", settledAt: this.#settled.get(line) ?? line, step });
  }

  // Keeps the bytes a read part carried and hands back the parts.
  #take(reads: readonly ReadPart[]): ContentPart[] {
    for (const { blob } of reads) {
      if (blob !== undefined) this.#blobs.set(blob[0], blob[1]);
    }

    return reads.map(({ part }) => part);
  }

  #addUser(row: UserRow, line: number): void {
    const { content } = row.message;
    if (typeof content !== "string" && headResultsOf(content).length > 0) {
      this.#addResults(row, content, line);
      return;
    }

    if (
      row.isCompactSummary === true &&
      typeof content === "string" &&
      this.#addSummary(row, content, line)
    ) {
      return;
    }

    const entry = this.#entry(withoutContent(row), line);
    this.#addTurn(row, content, recordExtension({ entries: [entry] }), line);
  }

  // A turn of the person's, or the harness's in the person's voice by the row's marks; `extensions` is the row
  // where the step keeps it, or the row's tail where the result before it keeps the row. The reader never
  // fabricates presence it cannot read: a row with no block gives no content.
  #addTurn(
    row: UserRow,
    content: string | readonly Block[],
    extensions: Extensions,
    line: number,
  ): void {
    const harnessWrote = row.isMeta === true || row.isCompactSummary === true;
    const kind = row.isCompactSummary === true ? COMPACT_SUMMARY_KIND : META_KIND;
    const parts = this.#take(partsOfContent(content, harnessWrote ? kind : undefined));
    this.#pushStep(
      {
        source: harnessWrote ? "system" : "user",
        start_time: row.timestamp,
        ...(parts.length === 0 ? {} : { content: parts }),
        extensions,
      },
      line,
    );
  }

  // The summary the harness writes after a boundary is that compaction's summary, not a turn of its own.
  #addSummary(row: UserRow, summary: string, line: number): boolean {
    const at = this.#openCompaction();
    const draft = at === undefined ? undefined : this.#drafts[at];
    if (at === undefined || draft?.kind !== "step" || draft.step.compaction === undefined)
      return false;

    const record = recordOf(draft.step);
    this.#drafts[at] = {
      kind: "step",
      settledAt: draft.settledAt,
      step: {
        ...draft.step,
        compaction: { ...draft.step.compaction, summary },
        extensions: recordExtension({
          entries: [...record.entries, this.#entry(withoutContent(row), line)],
        }),
      },
    };

    return true;
  }

  // The boundary a summary belongs to: the latest one, with only the harness's attachments written since.
  #openCompaction(): number | undefined {
    for (let index = this.#drafts.length - 1; index >= 0; index -= 1) {
      const draft = this.#drafts[index];
      if (draft?.kind !== "step") return undefined;

      const { compaction } = draft.step;
      if (compaction !== undefined) return compaction.summary === undefined ? index : undefined;
      if (draft.step.source !== "system") return undefined;
    }

    return undefined;
  }

  // A row holds one result in the measured store; one of several, or of a result and blocks after it, comes by a
  // write path no probe drives (GAPS several-block-result-row): the head run of results each on its call, the row
  // kept once on the first, and the blocks after the run the turn they read as.
  #addResults(row: UserRow, blocks: readonly Block[], line: number): void {
    const where = whereOf(this.#file, line, row);
    const results = headResultsOf(blocks);
    const rest = blocks.slice(results.length);
    if (rest.some((block) => block.type === "tool_result")) {
      throw new StoreError(where, { rule: "result-after-blocks" });
    }

    // The digest is over the results as this reader gives them, a persisted output restored whole where its file
    // stands, so the writer tells an edit past the block's preview from the output as recorded.
    const restored = results.map((block) => {
      const content = block.content as string | readonly Block[] | undefined;
      const named =
        typeof content === "string" && this.#callName(block.tool_use_id) === CUT_TOOL
          ? persistedPathOf(content)
          : undefined;
      const text = named === undefined ? undefined : this.#persistedOutput(named);

      return {
        block: text === undefined ? block : { ...block, content: text },
        content,
        text,
        named,
      };
    });
    const persisted = new Set(
      results.filter((_block, index) => restored[index]?.named !== undefined),
    );
    const entry = {
      ...this.#entry(withoutResultContent(row, results, persisted, rest), line),
      digest: resultDigest(restored.map(({ block }) => block)),
    };
    let response: AgentDraft | undefined;
    for (const [index, block] of results.entries()) {
      const { draft, id } = this.#answered(where, block);
      // One row is one record on one call of one response, so its results answer one response.
      if (response !== undefined && draft !== response) {
        throw new StoreError(where, { rule: "result-two-responses" });
      }

      response = draft;
      const { content, text } = restored[index] ?? { content: undefined, text: undefined };
      const output =
        content === undefined
          ? []
          : (this.#take(partsOfContent(text ?? content)) as OutputContentPart[]);
      draft.results.set(id, {
        ...(index === 0 ? { entry } : {}),
        line,
        output,
        errored: block.is_error === true,
        time: row.timestamp,
      });
      draft.end = row.timestamp;
    }

    if (rest.length > 0) this.#addTurn(row, rest, tailExtension(row), line);
  }

  // The tool the last draft making `id` called it by; the harness persists a Bash result alone, so only its block
  // is read back from the file (#persistedOutput), another tool's text of that shape standing as stored.
  #callName(id: unknown): string | undefined {
    if (typeof id !== "string") return undefined;

    for (const reads of this.#byCall.get(id)?.runs.values() ?? []) {
      const call = reads.find(({ action }) => action?.action_id === id)?.action;
      if (call !== undefined) return call.name;
    }

    return undefined;
  }

  // The output a persisted block naming `named` stands for (GAPS `persisted-output`): the file's text where the file
  // stands beside the session, else nothing, the block's own text being all the session holds once the file is gone.
  #persistedOutput(named: string): string | undefined {
    const file = join(this.#persisted, basename(named));

    return isFileSync(file) ? readFileSync(file, "utf8") : undefined;
  }

  // The response a result answers by the call it names: the one that made it, not yet answered. A second result
  // for a call on the chain refuses at its row, same row or later; a second result row off the chain is dead and
  // never reaches here (GAPS forked-chain). A head result on the chain for a call no row made refuses here too
  // (GAPS orphan-result).
  #answered(where: Where, block: Block): { readonly draft: AgentDraft; readonly id: string } {
    const id = block.tool_use_id;
    if (typeof id !== "string") throw new StoreError(where, { rule: "result-no-id" });

    const draft = this.#byCall.get(id);
    if (draft === undefined) throw new StoreError(where, { rule: "unknown-call", call: id });

    const earlier = draft.results.get(id);
    if (earlier === undefined) return { draft, id };

    if (earlier.line === where.line) {
      throw new StoreError(where, { rule: "second-result-in-row", call: id });
    }

    throw new StoreError(where, { rule: "second-result-row", call: id });
  }

  // The last draft making a call, as the drafts stand in the file, whatever order its rows came in (claimsCall).
  #indexCalls(draft: AgentDraft, reads: readonly ReadPart[]): void {
    for (const { action } of reads) {
      if (action === undefined) continue;

      if (claimsCall(this.#byCall.get(action.action_id)?.position, draft.position)) {
        this.#byCall.set(action.action_id, draft);
      }
    }
  }

  // A row holds one block in the measured store and several under a write path no probe drives (GAPS
  // several-block-row); either way its blocks are one run at its index, in the row's order.
  #addAssistant(row: AssistantRow, line: number): void {
    if (isSyntheticRow(row)) {
      this.#addSynthetic(row, line);
      return;
    }

    this.#model = row.message.model;
    const reads = partsOfContent(row.message.content);
    this.#take(reads);
    const entry = this.#entry(withoutContent(row), line);
    const draft = this.#byMessage.get(row.message.id);
    const seen = responseRowOf(row);
    const { index } = seen;
    if (draft?.runs.has(index)) {
      throw new StoreError(whereOf(this.#file, line, row), {
        rule: "block-twice",
        response: row.message.id,
        block: index,
      });
    }

    if (draft !== undefined) {
      draft.entries.push(entry);
      draft.runs.set(index, reads);
      this.#indexCalls(draft, reads);
      if (index >= draft.last.index) draft.last = seen;
      draft.end = row.timestamp;
      return;
    }

    const opened: AgentDraft = {
      kind: "agent",
      settledAt: this.#settled.get(line) ?? line,
      position: this.#opened,
      start: row.timestamp,
      entries: [entry],
      runs: new Map([[index, reads]]),
      results: new Map(),
      last: seen,
      end: row.timestamp,
    };
    this.#drafts.push(opened);
    this.#opened += 1;
    this.#byMessage.set(row.message.id, opened);
    this.#indexCalls(opened, reads);
  }

  // A response the harness made up itself is text no model wrote (GAPS synthetic-row): the harness's own step,
  // its text marked, the row kept whole with its flag and model; the trajectory's model never comes from it.
  #addSynthetic(row: AssistantRow, line: number): void {
    const parts = this.#take(partsOfContent(row.message.content, SYNTHETIC_KIND));
    this.#pushStep(
      {
        source: "system",
        start_time: row.timestamp,
        ...(parts.length === 0 ? {} : { content: parts }),
        extensions: recordExtension({ entries: [this.#entry(withoutContent(row), line)] }),
      },
      line,
    );
  }

  // A notice (a system row of a subtype beside the boundary) rides whole. Where its subtype carries a text, the
  // text is the step's one text part, marked meta, and the row keeps it too; the resume sends a local command's
  // (measured at 2.1.353) and none of the other three (2.1.358), GAPS `notice`.
  #addSystem(row: SystemRow, line: number): void {
    if (row.subtype !== COMPACT_BOUNDARY) {
      const parts =
        typeof row.content === "string" ? this.#take(partsOfContent(row.content, META_KIND)) : [];
      this.#pushStep(
        {
          source: "system",
          start_time: row.timestamp,
          ...(parts.length === 0 ? {} : { content: parts }),
          extensions: recordExtension({ entries: [this.#entry(row, line)] }),
        },
        line,
      );
      return;
    }

    const { trigger, preTokens, postTokens } = row.compactMetadata;
    this.#pushStep(
      {
        source: "system",
        start_time: row.timestamp,
        compaction: { trigger, tokens_before: preTokens, tokens_after: postTokens },
        extensions: recordExtension({ entries: [this.#entry(row, line)] }),
      },
      line,
    );
  }

  #addAttachment(row: AttachmentRow, line: number): void {
    if (row.attachment.type === "environment") this.#environment ??= row.attachment;

    const content: ContentPart[] = [];
    for (const fragment of row.rendered ?? []) {
      content.push(...this.#take(partsOfContent(fragment.content, row.attachment.type)));
    }

    this.#pushStep(
      {
        source: "system",
        start_time: row.timestamp,
        ...(content.length === 0 ? {} : { content }),
        extensions: recordExtension({ entries: [this.#entry(withoutFragments(row), line)] }),
      },
      line,
    );
  }
}

/** The tool definition a shape row's tool reads as; the writer holds a document's `agent.tools` to it. */
export function toolDefinitionOf(tool: JsonObject): ToolDefinition {
  const { name, description, input_schema } = tool;

  return {
    name: typeof name === "string" ? name : "",
    ...(typeof description === "string" ? { description } : {}),
    ...(isJsonObject(input_schema) ? { input_schema } : {}),
  };
}

/** The system instructions a shape row reads as; the writer holds a document's `agent.system_instructions` to it. */
export function systemInstructionsOf(shape: ApiRequestShapeRow): string {
  return shape.shape.system
    .map((block) => block.text)
    .filter((text): text is string => typeof text === "string")
    .join("\n\n");
}

/**
 * The environment an environment attachment's snapshot reads as, the first chain row's cwd standing in for a
 * working directory it does not name; the writer holds a document's `environments` to it.
 */
export function environmentOf(
  snapshot: unknown,
  rowCwd: string | undefined,
): EnvironmentDefinition | undefined {
  const fields = isJsonObject(snapshot) ? snapshot : {};
  const cwd = typeof fields.workingDirectory === "string" ? fields.workingDirectory : rowCwd;
  if (cwd === undefined) return undefined;

  return {
    cwd,
    ...(typeof fields.platform === "string" ? { os: fields.platform } : {}),
    ...(typeof fields.osVersion === "string" ? { os_version: fields.osVersion } : {}),
    ...(typeof fields.shell === "string" ? { shell: fields.shell } : {}),
  };
}

function trajectoryHeaderOf(source: Source, built: Built): Trajectory {
  const environment = environmentOf(built.environment?.snapshot, built.cwd);
  const record: TrajectoryRecord = {
    file: source.file,
    after: built.after,
    ...(source.parent?.meta === undefined ? {} : { meta: source.parent.meta }),
  };
  const { start, end } = built;

  return {
    ...(source.parent === undefined
      ? {}
      : {
          parent_trajectory_id: source.sessionId,
          parent_reason: SUBAGENT_REASON,
          ...(source.parent.actionId === undefined
            ? {}
            : { parent_action_id: source.parent.actionId }),
          ...(source.parent.stepId === undefined ? {} : { parent_step_id: source.parent.stepId }),
        }),
    ...(start === undefined ? {} : { start_time: start }),
    ...(end === undefined ? {} : { end_time: end }),
    ...(built.count === 0 ? {} : { first_step_id: 1 }),
    agent: {
      name: HARNESS_NAME,
      version: source.version,
      ...(built.model === undefined
        ? {}
        : { model: { name: built.model, provider: ANTHROPIC_PROVIDER } }),
      ...(built.shape === undefined
        ? {}
        : {
            system_instructions: systemInstructionsOf(built.shape),
            tools: built.shape.shape.tools.map(toolDefinitionOf),
          }),
    },
    ...(environment === undefined ? {} : { environments: [environment] }),
    extensions: {
      [VERBATIM_EXTENSION_NAMESPACE]: {
        harness: { name: HARNESS_NAME, version: source.version },
        record,
      } satisfies Record<NamespaceKey<"trajectory">, unknown> as unknown as JsonObject,
    },
  };
}

/** What the first chain row names: the session, and the version the file's rows were written by. */
interface FirstRow {
  readonly sessionId: string;
  readonly version: string;
}

/**
 * What the first pass over a file gives: the chain index, the versions its chain rows say they were written by
 * (each once, in the order first seen: a session resumed by another binary holds rows of both), what the first
 * chain row names, the first agent id a chain row carries, and the line of the last row, where the second pass
 * stops.
 */
interface Scan {
  readonly index: ChainIndex;
  readonly versions: readonly string[];
  readonly first: FirstRow | undefined;
  readonly agentId: string | undefined;
  readonly lastLine: number;
}

async function scanRows(file: string): Promise<Scan> {
  const index = new ChainIndex();
  const versions = new Set<string>();
  let first: FirstRow | undefined;
  let agentId: string | undefined;
  let lastLine = 0;
  for await (const line of readRows(file)) {
    lastLine = line.line;
    index.add(line);
    if (!isChainRow(line.row)) continue;

    versions.add(line.row.version);
    first ??= { sessionId: line.row.sessionId, version: line.row.version };
    if (typeof line.row.agentId === "string") agentId ??= line.row.agentId;
  }

  return { index, versions: [...versions], first, agentId, lastLine };
}

/**
 * The steps of one file, each given as it settles, and the trajectory's header given back when the rows end; the
 * bytes the parts name go to `blobs`, and `seen` meets each step on its way out.
 */
async function* stepsOf(
  source: Source,
  scan: Scan,
  blobs: Map<Sha256Urn, Uint8Array>,
  seen?: (step: Step) => void,
): AsyncGenerator<Step, Trajectory> {
  const dead = scan.index.deadLines();
  const builder = new Builder(source.path, source.persisted, dead, scan.index.settledLines(dead));
  // A row appended since the first pass is left for the next read, so both passes see one file.
  for await (const line of readRows(source.path)) {
    if (line.line > scan.lastLine) break;

    for (const step of builder.add(line)) {
      seen?.(step);
      yield step;
    }
  }

  const built = builder.finish();
  for (const step of built.steps) {
    seen?.(step);
    yield step;
  }
  for (const [digest, bytes] of built.blobs) blobs.set(digest, bytes);

  return trajectoryHeaderOf(source, built);
}

// A walk of its own, not pathsUnder: that sorts whole paths, which puts a-b/ before a/ where nested sidechains
// read in directory order.
function sidechainFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];

  const files: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path, { throwIfNoEntry: false })?.isDirectory() === true) {
      files.push(...sidechainFiles(path));
    } else if (SESSION_FILE_SUFFIX.test(name)) {
      files.push(path);
    }
  }

  return files;
}

// The meta file stamps no version of its own; its refusal names the one the sidechain's rows say. The file is held
// to the schema's subagentMeta, the one rule a retained meta is held to as well (GAPS `unlinked-sidechain`).
function metaOf(file: string, version: string): SubagentMeta | undefined {
  const metaPath = file.replace(SESSION_FILE_SUFFIX, SUBAGENT_META_SUFFIX);
  if (!existsSync(metaPath)) return undefined;

  const where = { file: metaPath, line: 1, version };
  const parsed = readJson(where);
  const fault = faultOf("subagentMeta", parsed);
  if (fault !== undefined) throw new StoreError(where, { rule: "meta-shape", ...fault });

  return parsed as SubagentMeta;
}

/** What the main file's steps leave for the sidechains and the tail: the step id of the first step making each action, by the action's id, and the first step's start. */
class MainFacts {
  readonly spawning = new Map<string, number>();
  start: string | undefined;
  #count = 0;

  /** Meets each step of the main file on its way out. */
  seen(step: Step): void {
    this.#count += 1;
    this.start ??= step.start_time;
    for (const action of step.actions ?? []) {
      if (!this.spawning.has(action.action_id)) this.spawning.set(action.action_id, this.#count);
    }
  }
}

// The main trajectory, then each sidechain under the session's folder, each read once the one before was drawn
// whole: a sidechain's parent link needs the main's actions, and the tail the main's start and every file's
// versions and bytes.
async function* trajectoriesOf(
  path: string,
  scan: Scan,
  first: FirstRow,
): AsyncGenerator<StreamedTrajectory, SessionTail> {
  const { sessionId } = first;
  const blobs = new Map<Sha256Urn, Uint8Array>();
  const versions = new Set(scan.versions);
  const main = new MainFacts();
  yield {
    session_id: sessionId,
    trajectory_id: sessionId,
    steps: stepsOf(
      {
        file: basename(path),
        path,
        persisted: toolResultsDir(path, sessionId),
        sessionId,
        trajectoryId: sessionId,
        version: first.version,
      },
      scan,
      blobs,
      (step) => main.seen(step),
    ),
  };

  for (const file of sidechainFiles(join(dirname(path), sessionId, SUBAGENTS_DIR))) {
    const sidechain = await scanRows(file);
    for (const version of sidechain.versions) versions.add(version);
    const version = sidechain.first?.version ?? first.version;
    const meta = metaOf(file, version);
    const stepId = meta?.toolUseId === undefined ? undefined : main.spawning.get(meta.toolUseId);
    const trajectoryId = sidechain.agentId ?? basename(file).replace(SESSION_FILE_SUFFIX, "");
    yield {
      session_id: sessionId,
      trajectory_id: trajectoryId,
      steps: stepsOf(
        {
          file: relative(dirname(path), file),
          path: file,
          persisted: toolResultsDir(path, sessionId),
          sessionId,
          trajectoryId,
          version,
          parent: { actionId: stepId === undefined ? undefined : meta?.toolUseId, stepId, meta },
        },
        sidechain,
        blobs,
      ),
    };
  }

  return {
    meta: {
      schema_version: ATIF_SCHEMA_VERSION,
      document_type: "trajectories",
      ...(main.start === undefined ? {} : { create_time: main.start }),
    },
    extensions: [],
    blobs,
    writtenBy: [...versions],
  };
}

/**
 * The session file at `path`, with its sidechains, as a stream of trajectories with the bytes its images name in
 * the tail. The session record declares nothing the file derives: its start, end, and rollup come from the
 * trajectories that name the session, the sidechains included; this plug-in's rows carry no field of it.
 *
 * @throws {StoreError} the file has no chain row; a row out of its kind's shape, or a result answering no call,
 *   refuses as the stream is drawn
 */
async function streamSession(path: string): Promise<SessionStream> {
  const scan = await scanRows(path);
  const { first } = scan;
  if (first === undefined) {
    throw new StoreError({ file: path, line: 1 }, { rule: "no-chain-rows" });
  }

  const session: SessionRecord = { type: "session", session_id: first.sessionId, session: {} };

  return { sessions: [session], trajectories: trajectoriesOf(path, scan, first) };
}

/**
 * The session file at `path`, with its sidechains, as one ATIF document with the bytes its images name: the stream
 * folded.
 *
 * @throws {StoreError} a row is out of its kind's shape, or a result answers no call
 */
export async function readSession(path: string): Promise<SessionDocument> {
  return sessionDocumentOf(await streamSession(path));
}

/**
 * The session under `home` with `id` as a stream, or nothing when the harness has not written its file yet.
 *
 * @throws {Error} the id is not a UUID, or the file is there and a row of it is out of its kind's shape
 */
export async function readById(home: string, id: string): Promise<SessionStream | undefined> {
  const path = locate(home, id);

  return path === undefined ? undefined : streamSession(path);
}
