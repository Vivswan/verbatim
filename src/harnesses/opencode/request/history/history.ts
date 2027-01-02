// The messages the request carries, as 2.7.0 replays them from the store's rows (history.ts, recent-text.ts):
// the boundary a read starts from, the kept text after a compaction, the notes and notices between steps, and
// the prompt's size the compaction decision reads.

import { type Estimate, estimatePrompt, promptTokens } from "@opencode/core/session/compaction";
import { kept as keptStored, messageToText } from "@opencode/core/session/recent-text";
import { estimate as estimateTokens } from "@opencode/core/util/token";
import { stepIdAt } from "../../../../atif/document/model.ts";
import { verbatimExtension } from "../../../../atif/document/records.ts";
import type { Profile } from "../../../../profile/store/records.ts";
import type { Origin, Tool } from "../../../../request/records.ts";
import {
  type FieldKey,
  fieldPath,
  isJsonObject,
  type JsonObject,
} from "../../../../shared/json.ts";
import type { ProviderEntry } from "../../harness/provider.ts";
import { incompleteResponse, type MessageModel, tokensOf } from "../../harness/records.ts";
import type {
  AdmittedAgentStep,
  AdmittedCompactionStep,
  AdmittedSession,
  AdmittedStep,
} from "../../session/admitted.ts";
import type { StoreSite } from "../../session/output.ts";
import {
  assistantRow,
  compactionRetained,
  idleRow,
  recentRow,
  settledRow,
  userRow,
} from "../../session/write.ts";
import { replaysNotice } from "../derive/epoch.ts";
import {
  type Cloned,
  freeformSchema,
  type LanguageModel,
  metadataKeyOf,
  systemOf,
} from "../wire/wire.ts";
import { checkpointOf } from "./checkpoint.ts";
import {
  agentBuilt,
  type Built,
  capabilitiesOf,
  prepared,
  type Replay,
  type Row,
  type RowDefaults,
  switchedBuilt,
  type Takes,
  userBuilt,
} from "./render.ts";

const CHECKPOINT_ENTRY_SEPARATOR = "\n\n";

export const PARAGRAPH_BREAK = "\n\n";

// The heading a summary written under the earlier template carries (compaction.ts LEGACY_HEADING, which the package
// does not export), which asks the rewrite paragraph.
export const LEGACY_HEADING = "## Additional Context";

// The compaction rules of 2.7.0 the package does not export (compaction.ts): the tail kept beside a summary, the
// reserve a summary request keeps, the reply's floor, and the nudge the harness holds room for; the token count is
// the package's own (estimateTokens).
const KEEP_TOKENS = 15_000;

/** The prompt's texts and the live body's tools: what the harness's character estimate counts beyond the messages. */
export interface Frame {
  readonly system: readonly string[];
  readonly tools: readonly Tool[];
}

/** What a prompt is sized under beside its rows and frame (compaction.ts estimatePrompt): the request's model under its entry with its protocol's key, and the media it takes. */
export interface Sizing {
  readonly replay: Replay;
  readonly takes: Takes;
}

/** The context the package sizes a prompt from (session/context.ts Loaded). */
type Loaded = Parameters<typeof estimatePrompt>[0];

/** A tool as the package's estimate counts it (compaction.ts estimateTool): a definition's name, description and schema. */
type Definition = Loaded["tools"]["definitions"][number];

/**
 * What a rendered message is to its step: a response's `reply`, the one its usage counted; the step's `own` message
 * otherwise (a person's, a checkpoint, the turn's); a tool `result`; or a switch row's `note`, no message of the
 * step's. A compaction's kept tail starts at a reply or an own message.
 */
type RenderedKind = "reply" | "own" | "result" | "note";

/** One built message with the step it renders and what it is to that step. */
export interface Rendered {
  readonly step: number;
  readonly built: Built;
  readonly kind: RenderedKind;
}

/** The prompt's size as the harness takes it; `matching` says the usage stands for this request's own size. */
export interface PromptSize extends Estimate {
  readonly matching: boolean;
}

export function stepPath(index: number, ...keys: FieldKey[]): string {
  return fieldPath("steps", index, ...keys);
}

// The harness's count of the entries' canonical parts (compaction.ts estimatePart), as the render counted them.
export function estimateEntries(entries: readonly Rendered[]): number {
  return entries.reduce((sum, entry) => sum + entry.built.estimate, 0);
}

// The entries as the harness prepares them (prepared: the media the model takes, within its bound), each entry
// keeping its step.
export function preparedEntries(entries: readonly Rendered[], takes: Takes): Rendered[] {
  const made = prepared(
    entries.map((entry) => entry.built),
    takes,
  );

  return entries.map((entry, index) => ({ ...entry, built: made[index] ?? entry.built }));
}

// A live body's tool as the package's estimate takes it: a function's own schema; for a custom tool the one-field
// schema the compiler declares it over (wire.ts freeformSchema), under the field's fallback name, the session's own
// counting for little and being unknown here. Either may differ from the harness's own by a few characters.
function definitionOf(tool: Tool): Definition {
  if (tool.type === "function") {
    return {
      type: "tool",
      name: tool.name,
      description: tool.description ?? "",
      inputSchema: tool.parameters,
    } as Definition;
  }

  return {
    type: "tool",
    name: String(tool.body.name ?? ""),
    description: String(tool.body.description ?? ""),
    inputSchema: freeformSchema("input"),
  } as Definition;
}

// The context the package sizes a prompt from, as far as the estimate reads it. Each row gets an id: the estimate
// tells the measured response's own message from the rest by it. The first block goes in as the agent's prompt, the
// rest as the sources the package joins; with no first block the package would count its own default prompt
// (model-request.ts baseTranscript), so that body is refused.
function loadedOf(sizing: Sizing, rows: readonly Row[], frame: Frame): Loaded {
  const { replay, takes } = sizing;
  const [prompt, ...sources] = frame.system;
  if (prompt === undefined || prompt === "") {
    throw new Error("the live body carries no system block to size the prompt by");
  }

  return {
    messages: rows.map((row, index) => ({ ...row, id: String(index) })),
    model: {
      ref: { providerID: replay.pinned, id: replay.model },
      capabilities: capabilitiesOf(takes),
      model: { provider: takes.provider, api: { name: takes.api, metadataKey: replay.key } },
    },
    tools: { definitions: frame.tools.map(definitionOf) },
    agent: { info: { system: prompt } },
    initial: sources.map((text, index) => ({ key: String(index), text })),
  } as unknown as Loaded;
}

// The system blocks and the tools as the harness counts them: the package's own estimate over the frame alone.
export function estimateFrame(sizing: Sizing, frame: Frame): number {
  return estimatePrompt(loadedOf(sizing, [], frame)).estimated;
}

/**
 * The steps a history is read from, as the walk admitted them, with the profile the writer's rows take and the index
 * the resume settlement reaches from (`settledFromOf`).
 */
export interface StepRows {
  readonly steps: readonly AdmittedStep[];
  readonly profile: Profile;
  readonly settledFrom: number;
  /** Where the written store keeps a cut result's whole output, which the row's note names (session/output.ts). */
  readonly site: StoreSite;
}

/**
 * The index the harness settles incomplete responses from on resume (history.ts incompleteAssistants: the rows at
 * or after the latest completed compaction, rendered or not), -1 with no completed compaction. The package exports
 * that read over its database and a session id, which the derive has not, so the rule is spelled here.
 */
export function settledFromOf(steps: readonly AdmittedStep[]): number {
  return steps.findLastIndex((step) => step.kind === "compaction" && step.outcome === "completed");
}

// Whether the response at `index` is settled on resume: incomplete, and within the settlement's reach.
function settledAt(rows: Pick<StepRows, "steps" | "settledFrom">, index: number): boolean {
  const step = rows.steps[index];

  return step !== undefined && index >= rows.settledFrom && incompleteResponse(step.step);
}

/** The latest completed compaction whose checkpoint rendered, the one a read starts from (history.ts), and whether it is a replayed window. */
interface Boundary {
  readonly index: number;
  readonly native: boolean;
}

type RecentMessage = Parameters<typeof messageToText>[0];

type StoredCompaction = Parameters<typeof keptStored>[0];

// A step's row as the harness reads it: a response's settled on resume where the settlement reaches it, any other
// as the writer builds it. A stored compaction's kept steps precede the settlement's reach; a new compaction's tail
// does not.
function readRow(rows: StepRows, index: number, row: Row): Row {
  return settledAt(rows, index) ? settledRow(row) : row;
}

// One step as the recent part of a checkpoint shows it: the package's own rendering (recent-text.ts messageToText)
// over the row the writer builds for the step. The row's identity columns are not among what the recent part
// reads, so the writer's row stands for the message.
function recentText(rows: StepRows, index: number): string {
  const step = rows.steps[index];
  if (step === undefined) return "";

  const row = readRow(rows, index, recentRow(step, rows.profile, rows.site));

  return messageToText(row as RecentMessage);
}

/**
 * The text a compaction keeps verbatim (history.ts withRecentText): every step from the one its `keepID` names up
 * to the compaction, each as the recent part shows it, the empty ones left out; where the record names no step the
 * harness finds, the text the row stored, as the package reads it (recent-text.ts kept), which a compaction
 * written from elsewhere lacks.
 */
export function keptText(rows: StepRows, index: number): string {
  const { steps } = rows;
  const record = steps[index]?.record ?? {};
  const keepId = (record.metadata as { keepID?: unknown } | undefined)?.keepID;
  // The id is found across the whole session, as the harness finds it (history.ts recentText); one past the
  // compaction leaves an empty range, and an empty text in place of the stored one.
  const start =
    typeof keepId === "string" ? steps.findIndex((step) => step.record.id === keepId) : -1;
  if (start === -1) return keptStored({ metadata: record.metadata } as unknown as StoredCompaction);

  return steps
    .slice(start, index)
    .map((_step, offset) => recentText(rows, start + offset))
    .filter((text) => text !== "")
    .join(CHECKPOINT_ENTRY_SEPARATOR);
}

/** What a compaction step leaves of the history: the checkpoint's row, its entries, and whether they are a replayed window. */
interface CompactionEntries {
  readonly row: Row;
  readonly entries: Rendered[];
  readonly native: boolean;
}

// A text checkpoint and a replayed window each stand for everything before them; one still running or failed, or
// a skipped window, leaves the history as it was (nothing). The record's fields that stay with the step's summary
// are the writer's own rule, so an edited summary replays no window.
function compactionEntries(
  input: HistoryInput,
  rows: StepRows,
  step: AdmittedCompactionStep,
  index: number,
  stepId: number,
): CompactionEntries | undefined {
  if (step.outcome !== "completed") return undefined;

  const checkpoint = checkpointOf({
    summary: step.summary,
    recent: keptText(rows, index),
    record: compactionRetained(step.step, step.record),
    stepId,
    model: input.model,
    pinned: input.defaults.pinned,
  });
  if (checkpoint.kind === "skipped") return undefined;

  return {
    row: checkpoint.row,
    entries: checkpoint.built.map((built) => ({ step: index, built, kind: "own" })),
    native: checkpoint.native,
  };
}

function rowsOf(input: HistoryInput): StepRows {
  const { steps } = input.root;

  return { steps, profile: input.profile, settledFrom: settledFromOf(steps), site: input.site };
}

/** What the history is built from: the root session as the walk admitted it, the request's model and its protocol's native key, the row defaults, the profile whose exemplars the rows take. */
interface HistoryInput {
  readonly root: AdmittedSession;
  /** The bare id of the request's model, the one every stored model is compared to. */
  readonly model: string;
  readonly key: string;
  readonly defaults: RowDefaults;
  readonly profile: Profile;
  /** The switch row the launch's move stores before the turn (movedRow), none for a session on the selection. */
  readonly moved: JsonObject | undefined;
  /** The sequence the session's instruction epoch started at, before which no instruction notice replays (replaysNotice); none without an epoch. */
  readonly epochStart: number | undefined;
  /** Where the written store keeps a cut result's whole output, which the row's note names (session/output.ts). */
  readonly site: StoreSite;
}

/** The history as the harness builds it: the messages, each with its step, and the boundary they start from. */
export interface History {
  /** The rows the harness reads from the boundary (history.ts), the checkpoint's first, whether or not each renders. */
  readonly loaded: Row[];
  readonly rendered: Rendered[];
  readonly boundary: Boundary | undefined;
}

// A holder's switch list as the rows the harness stores for it (idleRow), in the list's order, less an instruction
// notice the history drops before the epoch's start (replaysNotice).
export function idleRowsOf(entries: unknown, epochStart: number | undefined): Row[] {
  return Array.isArray(entries)
    ? entries
        .filter(isJsonObject)
        .filter((entry) => replaysNotice(entry, epochStart))
        .map(idleRow)
    : [];
}

// The notes of a holder's turn rows as the package's own builder replays them (switchedBuilt), in the rows' order,
// each on `step` under `origin`, the row's own where a rule names it: a switch within the model its effort note, a
// notice row a system message of its text; an idle row and any other switch make none.
function switchedNotes(
  rows: readonly Row[],
  input: HistoryInput,
  step: number,
  origin: Origin | ((row: Row) => Origin),
): Rendered[] {
  return rows.flatMap((row): Rendered[] => {
    const built = switchedBuilt(
      row,
      input.model,
      input.defaults.pinned,
      typeof origin === "function" ? origin(row) : origin,
    );

    return built === undefined ? [] : [{ step, built, kind: "note" }];
  });
}

/** The messages as the harness builds them, with the rows they are built over: a completed compaction that renders folds everything before it into its checkpoint and is the boundary; one that is skipped is no boundary and leaves the earlier messages. */
export function renderHistory(input: HistoryInput): History {
  const { root, model, key, defaults, profile } = input;
  const rows = rowsOf(input);
  const replay: Replay = { model, pinned: defaults.pinned, key };
  const header = verbatimExtension("trajectory", root.entry.trajectory)?.record;
  // The rows replay in the store's order (history.ts): the header's leading switch rows before every step, a
  // step's after its own messages.
  let loaded: Row[] = idleRowsOf(
    isJsonObject(header) ? header.leading_idle : undefined,
    input.epochStart,
  );
  let rendered: Rendered[] = switchedNotes(loaded, input, -1, (row) => ({
    from: "injected",
    kind: typeof row.type === "string" ? row.type : "idle",
  }));
  let boundary: Boundary | undefined;
  root.steps.forEach((step, index) => {
    const stepId = stepIdAt(root.entry, index);
    const idle = idleRowsOf(step.record.idle, input.epochStart);
    const notes = switchedNotes(idle, input, index, { from: "step", step: stepId });
    switch (step.kind) {
      case "compaction": {
        const checkpoint = compactionEntries(input, rows, step, index, stepId);
        if (checkpoint !== undefined) {
          loaded = [checkpoint.row];
          rendered = checkpoint.entries;
          boundary = { index, native: checkpoint.native };
        }
        loaded.push(...idle);
        rendered.push(...notes);

        return;
      }
      case "user": {
        const row = userRow(step);
        const built = userBuilt(row, { from: "step", step: stepId }, replay);
        loaded.push(row, ...idle);
        if (built !== undefined) rendered.push({ step: index, built, kind: "own" });
        rendered.push(...notes);

        return;
      }
      case "agent": {
        const row = readRow(rows, index, assistantRow(step, profile, rows.site));
        const { assistant, results } = agentBuilt(row, stepId, replay);
        loaded.push(row, ...idle);
        if (assistant !== undefined) {
          rendered.push({ step: index, built: assistant, kind: "reply" });
        }
        for (const built of results) rendered.push({ step: index, built, kind: "result" });
        rendered.push(...notes);

        return;
      }
      default:
        step satisfies never;
    }
  });
  // The move's switch is stored after every row, so its note ends the history at the turn's own index.
  if (input.moved !== undefined) {
    const moved = idleRowsOf([input.moved], input.epochStart);
    loaded.push(...moved);
    rendered.push(
      ...switchedNotes(moved, input, root.steps.length, {
        from: "injected",
        kind: "model-switched",
      }),
    );
  }

  return { loaded, rendered, boundary };
}

// Whether a response is one the provider counted the prompt by (compaction.ts hasMeasuredPrompt, which the package
// keeps to itself): one the writer files under the pinned entry (the row's model, as the walk admitted it), without
// an error, the abort a settled response gets on resume included (settledAt; measured: such a response at the
// ceiling drew a plain turn), with prompt tokens (the package's own promptTokens).
function measuresPrompt(step: AdmittedAgentStep, defaults: RowDefaults, settled: boolean): boolean {
  if (settled || step.error !== undefined || step.step.metrics === undefined) return false;

  return promptTokens(tokensOf(step.step)) > 0 && step.model.providerID === defaults.pinned;
}

// A counted response stands for the compaction request's own size only while its model, variant, and agent are
// that request's (compaction.ts measuredPrompt): the reference the compaction agent's configured model resolves
// to, the selection as the launch pins it with its variant as spelled (the agent's model keeps the config's
// spelling, `default` included); the response's model and variant as the writer files them.
function isMatching(
  step: AdmittedAgentStep,
  selection: MessageModel,
  defaults: RowDefaults,
): boolean {
  const agent = step.step.agent_name ?? defaults.agent;

  return (
    step.model.id === selection.id &&
    step.model.variant === selection.variant &&
    (defaults.agent === undefined || agent === defaults.agent)
  );
}

/** Whether the last counted response after `from` ran as this request would (compaction.ts measuredPrompt, which the package keeps to itself); false where none counted. */
export function anchorMatches(
  steps: readonly AdmittedStep[],
  from: number,
  selection: MessageModel,
  defaults: RowDefaults,
): boolean {
  const rows = { steps, settledFrom: settledFromOf(steps) };
  for (let index = steps.length - 1; index > from; index -= 1) {
    const step = steps[index];
    if (step === undefined || step.kind !== "agent") continue;
    if (measuresPrompt(step, defaults, settledAt(rows, index))) {
      return isMatching(step, selection, defaults);
    }
  }

  return false;
}

// The prompt's size as the harness takes it, the package's own estimate over the rows it reads: the last counted
// response's usage plus an estimate of what the provider has not counted since, its own results included, or the
// whole request estimated where none counted; `matching` is this derive's reading of that response.
export function promptSize(
  sizing: Sizing,
  loaded: readonly Row[],
  frame: Frame,
  matching: boolean,
): PromptSize {
  return { ...estimatePrompt(loadedOf(sizing, loaded, frame)), matching };
}

// The new turn as the row the harness stores for it, what its recent text and its size are read from.
export function turnRow(text: string): Row {
  return { type: "user", text };
}

/** One step's recent text, and whether it is a person's turn, where the kept tail starts when all fits. */
export interface Entry {
  readonly step: number;
  readonly text: string;
  readonly input: boolean;
}

// The steps since the boundary with a recent text, and the new turn after them, each as the recent part of a
// checkpoint shows it (recent-text.ts messageToText).
export function entriesSince(rows: StepRows, from: number, turn: Row | undefined): Entry[] {
  const { steps } = rows;
  const entries: Entry[] = [];
  steps.forEach((step, index) => {
    if (index <= from) return;

    const text = recentText(rows, index);
    if (text !== "") entries.push({ step: index, text, input: step.kind === "user" });
  });
  if (turn !== undefined) {
    const text = messageToText(turn as RecentMessage);
    entries.push({ step: steps.length, text, input: true });
  }

  return entries;
}

// The newest entries within the keep budget, one token more each for the separator (compaction.ts oldestToDrop).
function oldestKept(entries: readonly Entry[]): number {
  let total = 0;
  let start = entries.length;
  while (start > 0) {
    const next = total + estimateTokens(entries[start - 1]?.text ?? "") + 1;
    if (next > KEEP_TOKENS) break;

    total = next;
    start -= 1;
  }

  return start;
}

// Where the kept tail starts (compaction.ts recentStart): the newest entries within the budget; when all fit, the
// latest person's turn; one exchange alone, everything when the previous checkpoint kept text, else nothing.
export function keptStart(entries: readonly Entry[], previousKept: boolean): number {
  const start = oldestKept(entries);
  if (start > 0) return start;

  const latestInput = entries.findLastIndex((entry) => entry.input);
  if (latestInput > 0) return latestInput;

  return previousKept ? 0 : entries.length;
}

// The prompt's texts and the live body's tools, every one the compiler is handed (the vendor's estimateRequest
// counts each definition before lowering), what the harness's estimate counts beyond the messages.
export function frameOf(live: Cloned): Frame {
  return { system: systemOf(live), tools: live.request.tools ?? [] };
}

// What the request's prompt is sized under: the entry's input modalities with the language API the model speaks
// (the media pass's reading), and the model under its entry with the key its protocol reads native data by.
export function sizingOf(
  entry: ProviderEntry,
  languageModel: LanguageModel,
  model: string,
  pinned: string,
): Sizing {
  return {
    takes: { input: entry.input, provider: languageModel.provider, api: languageModel.api.name },
    replay: { model, pinned, key: metadataKeyOf(languageModel) },
  };
}
