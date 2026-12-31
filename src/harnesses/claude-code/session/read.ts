// One Claude Code session file into an ATIF document with nothing dropped. Each chain row of the chain the harness
// resumes (store/chain.ts) becomes a step, except that the rows of one model response fold into one agent step and
// a tool result folds into the action it answers (the blocks a result row holds after its results are the turn
// after it); the side rows between chain rows, and the chain rows off that chain, ride on the entry of the chain
// row that followed them, and the rows that trail the last one ride on the trajectory. Sidechain files beside the
// session become sibling trajectories. Each file is read twice, a row at a time: the first pass indexes the chain
// (store/chain.ts) and reads the file's identities, the second builds the steps. What stays in memory is the
// document: the steps with their parts, each step's record (its rows less their content), and the side rows whole.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { omit } from "es-toolkit";
import type { Blobs } from "../../../atif/document/blobs.ts";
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
  type ToolDefinition,
  type Trajectory,
  type TrajectoryWithSteps,
  VERBATIM_EXTENSION_NAMESPACE,
  verbatimExtension,
} from "../../../atif/document/records.ts";
import { deriveEnd } from "../../../atif/v2/hydrate.ts";
import { anthropic } from "../../../request/anthropic.ts";
import { messageOf } from "../../../shared/error.ts";
import { isJsonObject, type JsonObject } from "../../../shared/json.ts";
import type { SessionDocument } from "../../contract/records.ts";
import { stopReasonOf } from "../harness/end-state.ts";
import {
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

import { ChainIndex } from "../store/chain.ts";
import { resultDigest } from "../store/hash.ts";
import {
  fragmentFormsOf,
  headResultsOf,
  identityOf,
  partsOfContent,
  type ReadPart,
} from "../store/parts.ts";
import { type Line, readRows, StoreError, type Where, whereOf } from "../store/rows.ts";
import { faultOf } from "../store/schema.ts";
import { locate } from "./locate.ts";

const SUBAGENT_REASON = "subagent";

/**
 * Where a trajectory's rows came from and what it is to the document; `version` is the one the file's rows say
 * they were written by (the first chain row's), a sidechain file with no chain row taking the session's.
 */
interface Source {
  readonly file: string;
  readonly path: string;
  readonly sessionId: string;
  readonly trajectoryId: string;
  readonly version: string;
  readonly parent?: {
    readonly action: Action | undefined;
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

/** A step that needs no folding. */
interface StepDraft {
  readonly kind: "step";
  readonly step: Step;
}

type Draft = AgentDraft | StepDraft;

/** What a whole file yields: its steps, the bytes they name, what trailed them, and the trajectory header's parts. */
interface Built {
  readonly steps: readonly Step[];
  readonly blobs: ReadonlyMap<Sha256Urn, Uint8Array>;
  readonly after: readonly StoreRow[];
  readonly shape: ApiRequestShapeRow | undefined;
  readonly environment: Attachment | undefined;
  readonly model: string | undefined;
  readonly cwd: string | undefined;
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
function withoutResultContent(
  row: UserRow,
  results: readonly Block[],
  rest: readonly Block[],
): StoreRow {
  const emptied = (block: Block): Block =>
    Array.isArray(block.content) && block.content.length === 0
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

// A zero cache or reasoning count is the count's absence; leaving it out keeps a step equal to one that never had it.
function metricsOf(last: ResponseRow): StepMetrics {
  const usage = anthropic.parseUsage(last.usage);
  const { cache_read_tokens, cache_write_tokens, reasoning_tokens } = usage;

  return {
    input_tokens: usage.input_tokens,
    output_tokens: usage.output_tokens,
    ...(cache_read_tokens === 0 ? {} : { cache_read_tokens }),
    ...(cache_write_tokens === 0 ? {} : { cache_write_tokens }),
    ...(reasoning_tokens === 0 ? {} : { reasoning_tokens }),
    response_id: last.messageId,
  };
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

/** Folds a file's rows into steps, in file order; `dead` names the lines of the chain rows off the chain (ChainIndex.deadLines), which ride like side rows. */
class Builder {
  readonly #file: string;
  readonly #dead: ReadonlySet<number>;
  readonly #drafts: Draft[] = [];
  /** A response's draft by its message id, and the last draft making a call by the call's id. */
  readonly #byMessage = new Map<string, AgentDraft>();
  readonly #byCall = new Map<string, AgentDraft>();
  readonly #blobs = new Map<Sha256Urn, Uint8Array>();
  #pending: StoreRow[] = [];
  #shape: ApiRequestShapeRow | undefined;
  #environment: Attachment | undefined;
  #model: string | undefined;
  #cwd: string | undefined;

  constructor(file: string, dead: ReadonlySet<number>) {
    this.#file = file;
    this.#dead = dead;
  }

  add({ row, line }: Line): void {
    if (!isChainRow(row) || this.#dead.has(line)) {
      this.#carry(row);
      return;
    }

    this.#cwd ??= row.cwd;
    switch (row.type) {
      case "user":
        this.#addUser(row, line);
        return;
      case "assistant":
        this.#addAssistant(row, line);
        return;
      case "system":
        this.#addSystem(row, line);
        return;
      case "attachment":
        this.#addAttachment(row, line);
        return;
    }
  }

  finish(): Built {
    return {
      steps: this.#drafts.map((draft) => (draft.kind === "step" ? draft.step : stepOfAgent(draft))),
      blobs: this.#blobs,
      after: this.#pending,
      shape: this.#shape,
      environment: this.#environment,
      model: this.#model,
      cwd: this.#cwd,
    };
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

  #pushStep(step: Step): void {
    this.#drafts.push({ kind: "step", step });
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
    this.#addTurn(row, content, recordExtension({ entries: [entry] }));
  }

  // A turn of the person's, or the harness's in the person's voice by the row's marks; `extensions` is the row
  // where the step keeps it, or the row's tail where the result before it keeps the row. The reader never
  // fabricates presence it cannot read: a row with no block gives no content.
  #addTurn(row: UserRow, content: string | readonly Block[], extensions: Extensions): void {
    const harnessWrote = row.isMeta === true || row.isCompactSummary === true;
    const kind = row.isCompactSummary === true ? COMPACT_SUMMARY_KIND : META_KIND;
    const parts = this.#take(partsOfContent(content, harnessWrote ? kind : undefined));
    this.#pushStep({
      source: harnessWrote ? "system" : "user",
      start_time: row.timestamp,
      ...(parts.length === 0 ? {} : { content: parts }),
      extensions,
    });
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
      throw new StoreError(
        where,
        "a tool result row with a tool_result block after its other blocks",
      );
    }

    const entry = {
      ...this.#entry(withoutResultContent(row, results, rest), line),
      digest: resultDigest(results),
    };
    let response: AgentDraft | undefined;
    for (const [index, block] of results.entries()) {
      const { draft, id } = this.#answered(where, block);
      // One row is one record on one call of one response, so its results answer one response.
      if (response !== undefined && draft !== response) {
        throw new StoreError(where, "a tool result row answering two responses");
      }

      response = draft;
      const content = block.content as string | readonly Block[] | undefined;
      const output =
        content === undefined ? [] : (this.#take(partsOfContent(content)) as OutputContentPart[]);
      draft.results.set(id, {
        ...(index === 0 ? { entry } : {}),
        line,
        output,
        errored: block.is_error === true,
        time: row.timestamp,
      });
      draft.end = row.timestamp;
    }

    if (rest.length > 0) this.#addTurn(row, rest, tailExtension(row));
  }

  // The response a result answers, with the call it names: the one that made the call, not yet answered. A second
  // result for the call on the chain is refused at its row: a block of the same row, or a later row of the chain
  // (a second result row off the chain never reaches here: it rides as a dead row, GAPS forked-chain).
  #answered(where: Where, block: Block): { readonly draft: AgentDraft; readonly id: string } {
    const id = block.tool_use_id;
    if (typeof id !== "string") throw new StoreError(where, "tool result names no tool_use_id");

    const draft = this.#byCall.get(id);
    if (draft === undefined) throw new StoreError(where, `tool result for unknown call ${id}`);

    const earlier = draft.results.get(id);
    if (earlier === undefined) return { draft, id };

    if (earlier.line === where.line) {
      throw new StoreError(where, `a second result for call ${id} in one row`);
    }

    throw new StoreError(where, `two result rows of the chain answer call ${id}`);
  }

  // The last draft making a call, as the drafts stand in the file, whatever order its rows came in.
  #indexCalls(draft: AgentDraft, reads: readonly ReadPart[]): void {
    for (const { action } of reads) {
      if (action === undefined) continue;

      const holder = this.#byCall.get(action.action_id);
      if (holder === undefined || holder.position <= draft.position) {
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
      throw new StoreError(
        whereOf(this.#file, line, row),
        `response ${row.message.id} has two rows for block ${index}`,
      );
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
      position: this.#drafts.length,
      start: row.timestamp,
      entries: [entry],
      runs: new Map([[index, reads]]),
      results: new Map(),
      last: seen,
      end: row.timestamp,
    };
    this.#drafts.push(opened);
    this.#byMessage.set(row.message.id, opened);
    this.#indexCalls(opened, reads);
  }

  // A response the harness made up itself is text no model wrote (GAPS synthetic-row): the harness's own step,
  // its text marked, the row kept whole with its flag and model; the trajectory's model never comes from it.
  #addSynthetic(row: AssistantRow, line: number): void {
    const parts = this.#take(partsOfContent(row.message.content, SYNTHETIC_KIND));
    this.#pushStep({
      source: "system",
      start_time: row.timestamp,
      ...(parts.length === 0 ? {} : { content: parts }),
      extensions: recordExtension({ entries: [this.#entry(withoutContent(row), line)] }),
    });
  }

  // A notice (a system row of a subtype beside the boundary) rides whole. Where its subtype carries a text, the
  // text is the harness's own in the user's voice (a local command's output reached the next request as user
  // text, measured at 2.1.353), so it is the step's one text part, marked meta, and the row keeps it too.
  #addSystem(row: SystemRow, line: number): void {
    if (row.subtype !== COMPACT_BOUNDARY) {
      const parts =
        typeof row.content === "string" ? this.#take(partsOfContent(row.content, META_KIND)) : [];
      this.#pushStep({
        source: "system",
        start_time: row.timestamp,
        ...(parts.length === 0 ? {} : { content: parts }),
        extensions: recordExtension({ entries: [this.#entry(row, line)] }),
      });
      return;
    }

    const { trigger, preTokens, postTokens } = row.compactMetadata;
    this.#pushStep({
      source: "system",
      start_time: row.timestamp,
      compaction: { trigger, tokens_before: preTokens, tokens_after: postTokens },
      extensions: recordExtension({ entries: [this.#entry(row, line)] }),
    });
  }

  #addAttachment(row: AttachmentRow, line: number): void {
    if (row.attachment.type === "environment") this.#environment ??= row.attachment;

    const content: ContentPart[] = [];
    for (const fragment of row.rendered ?? []) {
      content.push(...this.#take(partsOfContent(fragment.content, row.attachment.type)));
    }

    this.#pushStep({
      source: "system",
      start_time: row.timestamp,
      ...(content.length === 0 ? {} : { content }),
      extensions: recordExtension({ entries: [this.#entry(withoutFragments(row), line)] }),
    });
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
  const first = built.steps[0];
  const end = deriveEnd(built.steps);

  return {
    ...(source.parent === undefined
      ? {}
      : {
          parent_trajectory_id: source.sessionId,
          parent_reason: SUBAGENT_REASON,
          ...(source.parent.action === undefined
            ? {}
            : { parent_action_id: source.parent.action.action_id }),
          ...(source.parent.stepId === undefined ? {} : { parent_step_id: source.parent.stepId }),
        }),
    ...(first?.start_time === undefined ? {} : { start_time: first.start_time }),
    ...(end === undefined ? {} : { end_time: end }),
    ...(built.steps.length === 0 ? {} : { first_step_id: 1 }),
    agent: {
      name: HARNESS_NAME,
      version: source.version,
      ...(built.model === undefined ? {} : { model: { name: built.model } }),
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

/** One file's trajectory with the bytes its parts name, and the versions its chain rows say they were written by. */
interface ReadTrajectory {
  readonly trajectory: TrajectoryWithSteps;
  readonly blobs: ReadonlyMap<Sha256Urn, Uint8Array>;
  readonly versions: readonly string[];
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

/** The action a sidechain's meta names, at the step of the main trajectory making it. */
interface Spawning {
  readonly action: Action;
  readonly stepId: number;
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

async function trajectoryOf(source: Source, scan: Scan): Promise<ReadTrajectory> {
  const builder = new Builder(source.path, scan.index.deadLines());
  // A row appended since the first pass is left for the next read, so both passes see one file.
  for await (const line of readRows(source.path)) {
    if (line.line > scan.lastLine) break;

    builder.add(line);
  }

  const built = builder.finish();

  return {
    trajectory: {
      type: "trajectory",
      session_id: source.sessionId,
      trajectory_id: source.trajectoryId,
      trajectory: trajectoryHeaderOf(source, built),
      steps: built.steps,
    },
    blobs: built.blobs,
    versions: scan.versions,
  };
}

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
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(metaPath, "utf8"));
  } catch (error) {
    throw new StoreError(where, `not JSON: ${messageOf(error)}`);
  }

  const fault = faultOf("subagentMeta", parsed);
  if (fault !== undefined) throw new StoreError(where, `subagent meta ${fault}`);

  return parsed as SubagentMeta;
}

// The main trajectory's actions by id, each at the first step making it: where a sidechain's meta names its call.
function spawningOf(main: TrajectoryWithSteps): ReadonlyMap<string, Spawning> {
  const spawning = new Map<string, Spawning>();
  for (const [index, step] of main.steps.entries()) {
    for (const action of step.actions ?? []) {
      if (!spawning.has(action.action_id)) {
        spawning.set(action.action_id, { action, stepId: index + 1 });
      }
    }
  }

  return spawning;
}

async function sidechainTrajectory(
  file: string,
  sessionPath: string,
  sessionId: string,
  spawning: ReadonlyMap<string, Spawning>,
  sessionVersion: string,
): Promise<ReadTrajectory> {
  const scan = await scanRows(file);
  const version = scan.first?.version ?? sessionVersion;
  const meta = metaOf(file, version);
  const spawned = meta?.toolUseId === undefined ? undefined : spawning.get(meta.toolUseId);

  return trajectoryOf(
    {
      file: relative(dirname(sessionPath), file),
      path: file,
      sessionId,
      trajectoryId: scan.agentId ?? basename(file).replace(SESSION_FILE_SUFFIX, ""),
      version,
      parent: { action: spawned?.action, stepId: spawned?.stepId, meta },
    },
    scan,
  );
}

/**
 * The session file at `path`, with its sidechains, as one ATIF document with the bytes its images name.
 *
 * @throws {StoreError} a row is out of its kind's shape, or a result answers no call
 */
export async function readSession(path: string): Promise<SessionDocument> {
  const scan = await scanRows(path);
  const { first } = scan;
  if (first === undefined) {
    throw new StoreError({ file: path, line: 1 }, "session file has no chain rows");
  }

  const sessionId = first.sessionId;
  const main = await trajectoryOf(
    { file: basename(path), path, sessionId, trajectoryId: sessionId, version: first.version },
    scan,
  );
  const spawning = spawningOf(main.trajectory);
  const sidechains: ReadTrajectory[] = [];
  for (const file of sidechainFiles(join(dirname(path), sessionId, SUBAGENTS_DIR))) {
    sidechains.push(await sidechainTrajectory(file, path, sessionId, spawning, first.version));
  }
  // The session record declares nothing the file derives: its start, end, and rollup come from the trajectories
  // that name the session, the sidechains included; this plug-in's rows carry no field of it.
  const { start_time } = main.trajectory.trajectory;
  const session: SessionRecord = { type: "session", session_id: sessionId, session: {} };
  const blobs: Blobs = new Map([main, ...sidechains].flatMap((read) => [...read.blobs]));
  const writtenBy = [...new Set([main, ...sidechains].flatMap((read) => read.versions))];

  return {
    trajectory: {
      meta: {
        schema_version: ATIF_SCHEMA_VERSION,
        document_type: "trajectories",
        ...(start_time === undefined ? {} : { create_time: start_time }),
      },
      sessions: [session],
      trajectories: [main.trajectory, ...sidechains.map((read) => read.trajectory)],
      extensions: [],
    },
    blobs,
    writtenBy,
  };
}

/**
 * The session under `home` with `id` as one document, or nothing when the harness has not written its file yet.
 *
 * @throws {Error} the id is not a UUID, or the file is there and a row of it is out of its kind's shape
 */
export async function readById(home: string, id: string): Promise<SessionDocument | undefined> {
  const path = locate(home, id);

  return path === undefined ? undefined : await readSession(path);
}
