// One Codex thread into an ATIF v2 document with nothing dropped: its rollout, behind it the retained prefix of
// each rollout a header's `history_base` names (a reverted thread's lineage), read as one run of lines. A message
// item is a step, a reasoning item a part, a function call an action with its output; each keeps its line's
// envelope under the verbatim namespace, and every other line rides on the trajectory's extension record in file
// order, so the writer can put the files back as they were. One model response is one agent step: its items run
// until an output arrives, and the next assistant-side item after an output opens the next step. The lines come
// parsed and checked from rollout.ts.

import { basename } from "node:path";
import type { Blobs } from "../../../atif/document/blobs.ts";
import {
  type Action,
  ATIF_SCHEMA_VERSION,
  type AtifTrajectory,
  type ContentPart,
  type Extensions,
  type MediaSource,
  type OutputContentPart,
  type ReasoningPart,
  type Sha256Urn,
  type Step,
  type StepMetrics,
  type StepSource,
  type TrajectoryWithSteps,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../atif/document/records.ts";
import type { Mutable } from "../../../atif/document/util.ts";
import { compact } from "../../../request/util.ts";
import { isPresent } from "../../../shared/fs.ts";
import { type JsonObject, parsedObject } from "../../../shared/json.ts";
import type { SessionDocument } from "../../contract/records.ts";
import { blockKind } from "../harness/blocks.ts";
import {
  type ActionExtension,
  type BodyLine,
  type CompactedLine,
  type CompactionExtension,
  type ContextLine,
  type CustomToolCallItem,
  type CustomToolCallOutputItem,
  type FunctionCallItem,
  type FunctionCallOutputItem,
  HARNESS_NAME,
  type InjectedKind,
  type KeptItem,
  type KeptUsage,
  type MessageContentPart,
  type MessageItem,
  type PartExtension,
  type ReasoningItem,
  type ResponseItemLine,
  type Rollout,
  type StepExtension,
  type TokenUsageLine,
  type TrajectoryExtension,
  type TurnContextLine,
} from "../harness/records.ts";
import { readLineage, refusal } from "../store/rollout.ts";
import { exitedNonZero, imageSourceOf, isBareItem, providerOf } from "../store/util.ts";
import { locate } from "./locate.ts";

const SOURCE_BY_ROLE: Readonly<Record<MessageItem["role"], StepSource>> = {
  developer: "system",
  user: "user",
  assistant: "agent",
};
const PARAGRAPH = "\n\n";

type AssistantItem = ReasoningItem | FunctionCallItem | CustomToolCallItem;

type OutputItem = FunctionCallOutputItem | CustomToolCallOutputItem;

/** A call the open step made, its output still to come. */
interface OpenAction {
  readonly action: Mutable<Action>;
  readonly extension: ActionExtension;
  output?: KeptItem;
}

/** An agent step as it accumulates: one response's items, then the outputs of the calls it made. */
interface OpenStep {
  readonly start_time: string;
  readonly items: KeptItem[];
  readonly content: ContentPart[];
  readonly actions: OpenAction[];
  end_time: string;
  metrics?: StepMetrics;
  usage?: KeptUsage;
}

function under(
  data: PartExtension | StepExtension | ActionExtension | CompactionExtension,
): Extensions {
  return { [VERBATIM_EXTENSION_NAMESPACE]: data as unknown as JsonObject };
}

/** The item whole, with its line's envelope. */
function kept(line: ResponseItemLine): KeptItem {
  return {
    line: compact({ timestamp: line.timestamp, ordinal: line.ordinal, metadata: line.metadata }),
    item: line.payload as unknown as JsonObject,
  };
}

// A base64 data URL's bytes become a blob by digest; any other URL stays a reference. The URL's own spelling
// lives in the kept item and comes back with it while the part is unchanged.
function imageSource(url: string, blobs: Map<Sha256Urn, Uint8Array>): MediaSource {
  const { bytes, ...source } = imageSourceOf(url);
  if (source.digest === undefined || bytes === undefined) return source;

  blobs.set(source.digest, bytes);

  return { ...source, size_bytes: bytes.byteLength };
}

function contentPart(
  part: MessageContentPart,
  item: number | undefined,
  injected: InjectedKind | undefined,
  blobs: Map<Sha256Urn, Uint8Array>,
): OutputContentPart {
  const extension: PartExtension = compact({
    item,
    injected: injected === undefined ? undefined : { kind: injected },
  });
  // A part with nothing to keep (an output part) carries no record: a namespace holds a record or nothing.
  const extensions = Object.keys(extension).length === 0 ? undefined : under(extension);
  if (part.type === "input_image") {
    return compact({ type: "image", source: imageSource(part.image_url, blobs), extensions });
  }

  return compact({ type: "text", text: part.text, extensions });
}

function injectedKind(
  part: MessageContentPart,
  line: ResponseItemLine,
  baseText: string | undefined,
): InjectedKind | undefined {
  return blockKind({
    assistant: false,
    retained: line.metadata?.retained_source !== undefined,
    text: part.type === "input_text" ? part.text : undefined,
    baseText,
  });
}

function messageStep(
  line: ResponseItemLine,
  item: MessageItem,
  baseText: string | undefined,
  blobs: Map<Sha256Urn, Uint8Array>,
): Step {
  const kinds = item.content.map((part) => injectedKind(part, line, baseText));
  const content = item.content.map((part, index) => contentPart(part, 0, kinds[index], blobs));
  const injected = kinds.length > 0 && kinds.every((kind) => kind !== undefined);

  // An item with no part reads as a step with no content: the file spells none and an empty list alike.
  return compact({
    source: injected ? "system" : SOURCE_BY_ROLE[item.role],
    start_time: line.timestamp,
    end_time: line.timestamp,
    content: content.length === 0 ? undefined : content,
    extensions: under({ items: [kept(line)] }),
  });
}

function bareStep(line: ResponseItemLine): Step {
  return {
    source: "system",
    start_time: line.timestamp,
    end_time: line.timestamp,
    extensions: under({ items: [kept(line)] }),
  };
}

function compactionStep(line: CompactedLine): Step {
  const payload = line.payload;

  return {
    source: "system",
    start_time: line.timestamp,
    end_time: line.timestamp,
    compaction: { summary: line.payload.message },
    extensions: under({
      compacted: { line: { timestamp: line.timestamp, ordinal: line.ordinal }, payload },
    }),
  };
}

// The text is the content joined, else the summary joined, a summary alone meaning summarized; the kept item
// holds the lists themselves, which go back as they were while the part reads back to them.
function reasoningPart(item: ReasoningItem, index: number): ReasoningPart {
  const summary = item.summary.map((part) => part.text).join(PARAGRAPH);
  const text =
    item.content === undefined ? summary : item.content.map((p) => p.text).join(PARAGRAPH);
  const extension: PartExtension = { item: index };

  return {
    type: "reasoning",
    reasoning: compact({
      text,
      summarized: item.content === undefined ? true : undefined,
      signature: item.encrypted_content,
    }),
    extensions: under(extension),
  };
}

// A function call's arguments as the object its text encodes; text that encodes an empty object, or no object at
// all, reads as none, since the file spells none and an empty object alike (the text stays in the kept item).
function argumentsOf(item: FunctionCallItem | CustomToolCallItem): JsonObject | undefined {
  if (item.type === "custom_tool_call") return { input: item.input };

  const parsed = parsedObject(item.arguments);

  return parsed === undefined || Object.keys(parsed).length === 0 ? undefined : parsed;
}

function openAction(
  line: ResponseItemLine,
  item: FunctionCallItem | CustomToolCallItem,
  index: number,
): OpenAction {
  const extension: ActionExtension = { item: index };

  return {
    action: compact({
      action_id: item.call_id,
      name: item.name,
      arguments: argumentsOf(item),
      start_time: line.timestamp,
    }),
    extension,
  };
}

function closedAction(open: OpenAction): Action {
  return { ...open.action, extensions: under(compact({ ...open.extension, output: open.output })) };
}

// The one text an output is, as a string or as a one-element list, which is the only shape a failed call's exit
// line is read from; the writer holds `errored` to the same shape.
function outputText(output: OutputItem["output"]): string | undefined {
  if (typeof output === "string") return output;

  const [only] = output;

  return output.length === 1 && only !== undefined && only.type !== "input_image"
    ? only.text
    : undefined;
}

function outputParts(
  output: OutputItem["output"],
  blobs: Map<Sha256Urn, Uint8Array>,
): OutputContentPart[] {
  if (typeof output === "string") return [{ type: "text", text: output }];

  return output.map((part) => contentPart(part, undefined, undefined, blobs));
}

// The record always carries the three cache and reasoning counts, so its zero is ATIF's absence; leaving a zero out
// keeps a step equal to one that never counted it, which is what a trajectory from elsewhere gives the writer.
function metricsOf(line: TokenUsageLine): StepMetrics {
  const usage = line.payload.usage;

  return compact({
    input_tokens: usage.input_tokens,
    output_tokens: usage.output_tokens,
    cache_read_tokens: usage.cached_input_tokens || undefined,
    cache_write_tokens: usage.cache_write_input_tokens || undefined,
    reasoning_tokens: usage.reasoning_output_tokens || undefined,
    response_id: line.payload.response_id,
  });
}

function openStep(line: ResponseItemLine): OpenStep {
  return {
    start_time: line.timestamp,
    end_time: line.timestamp,
    items: [],
    content: [],
    actions: [],
  };
}

function closedStep(open: OpenStep): Step {
  return compact({
    source: "agent",
    start_time: open.start_time,
    end_time: open.end_time,
    model: open.usage?.payload.model === undefined ? undefined : { name: open.usage.payload.model },
    content: open.content.length === 0 ? undefined : open.content,
    actions: open.actions.length === 0 ? undefined : open.actions.map(closedAction),
    metrics: open.metrics,
    extensions: under(compact({ items: open.items, usage: open.usage })),
  });
}

function addAssistantMessage(
  open: OpenStep,
  line: ResponseItemLine,
  item: MessageItem,
  blobs: Map<Sha256Urn, Uint8Array>,
): void {
  const index = open.items.length;
  open.items.push(kept(line));
  open.content.push(...item.content.map((part) => contentPart(part, index, undefined, blobs)));
  open.end_time = line.timestamp;
}

function addAssistantItem(open: OpenStep, line: ResponseItemLine, item: AssistantItem): void {
  const index = open.items.length;
  open.end_time = line.timestamp;
  if (item.type === "reasoning") {
    open.items.push(kept(line));
    open.content.push(reasoningPart(item, index));
    return;
  }

  open.items.push(kept(line));
  open.content.push({ type: "action", action_id: item.call_id });
  open.actions.push(openAction(line, item, index));
}

function attachOutput(
  where: string,
  open: OpenStep | undefined,
  line: ResponseItemLine,
  item: OutputItem,
  blobs: Map<Sha256Urn, Uint8Array>,
  writtenBy: string,
): void {
  const call = open?.actions.find((candidate) => candidate.action.action_id === item.call_id);
  if (open === undefined || call === undefined) {
    throw refusal(
      where,
      `an output for call "${item.call_id}", which no open response made`,
      writtenBy,
    );
  }

  call.action.output = outputParts(item.output, blobs);
  if (exitedNonZero(outputText(item.output) ?? "")) call.action.errored = true;
  call.action.end_time = line.timestamp;
  call.output = kept(line);
  open.end_time = line.timestamp;
}

/**
 * The walk over a thread's lines, the lineage's in order: steps close as the next one opens, context lines ride
 * beside them. The header that rules the blocks and names the version is the leaf's, as Codex puts the leaf's
 * session_meta before the lineage's items on resume.
 */
class Walk {
  readonly steps: Step[] = [];
  readonly context: ContextLine[] = [];
  readonly blobs = new Map<Sha256Urn, Uint8Array>();
  readonly #baseText: string | undefined;
  #open: OpenStep | undefined;

  constructor(leaf: Rollout) {
    this.#baseText = leaf.meta.payload.base_instructions?.text;
  }

  close(): void {
    if (this.#open !== undefined) this.steps.push(closedStep(this.#open));
    this.#open = undefined;
  }

  /** Take one line; `where` is its file and line number and `writtenBy` that file's version, for a refusal. */
  take(line: BodyLine, where: string, writtenBy: string): void {
    if (line.type === "compacted") {
      this.close();
      this.steps.push(compactionStep(line));
      return;
    }

    if (line.type !== "response_item") {
      this.#takeContext(line);
      return;
    }

    const item = line.payload;
    if (item.type === "function_call_output" || item.type === "custom_tool_call_output") {
      attachOutput(where, this.#open, line, item, this.blobs, writtenBy);
    } else if (item.type === "message" && item.role !== "assistant") {
      this.close();
      this.steps.push(messageStep(line, item, this.#baseText, this.blobs));
    } else if (item.type === "message") {
      addAssistantMessage(this.#response(line), line, item, this.blobs);
    } else if (isBareItem(item)) {
      this.close();
      this.steps.push(bareStep(line));
    } else {
      addAssistantItem(this.#response(line), line, item);
    }
  }

  // A usage record belongs to the response open when it arrives; one that finds none stays a context line.
  #takeContext(line: ContextLine): void {
    if (
      line.type === "token_usage_record" &&
      this.#open !== undefined &&
      this.#open.metrics === undefined
    ) {
      this.#open.metrics = metricsOf(line);
      this.#open.usage = {
        line: { timestamp: line.timestamp, ordinal: line.ordinal },
        payload: line.payload,
      };
      this.#open.end_time = line.timestamp;
      return;
    }

    this.context.push(line);
  }

  // An assistant-side item after an output, or after the response's usage record, belongs to the next
  // response, so to the next step.
  #response(line: ResponseItemLine): OpenStep {
    const answered = this.#open?.actions.some((call) => call.output !== undefined) ?? false;
    const counted = this.#open?.metrics !== undefined;
    if (this.#open === undefined || answered || counted) {
      this.close();
      this.#open = openStep(line);
    }

    return this.#open;
  }
}

/**
 * Read a rollout file, with the lineage its header names before it, into a session document: one session, one
 * trajectory, one extension record, and the bytes of every image the thread carried inline, by digest. The
 * thread starts where its oldest rollout did; its agent, model and base instructions are the leaf's, which Codex
 * resumes under.
 *
 * @throws {Error} a file cannot be read, a line is not one the verified codex-cli writes, in that line's shape, or
 * the lineage is not as its headers name it (readLineage)
 */
export async function read(path: string): Promise<SessionDocument> {
  const lineage = await readLineage(path);
  const leaf = lineage.at(-1) as Rollout;
  const walk = new Walk(leaf);
  for (const rollout of lineage) {
    for (const [index, line] of rollout.lines.entries()) {
      walk.take(line, `${rollout.path}:${index + 2}`, rollout.meta.payload.cli_version);
    }
  }
  walk.close();

  const { steps, context } = walk;
  const meta = leaf.meta.payload;
  const first = lineage[0] as Rollout;
  const lastTurn = context.findLast(
    (line): line is TurnContextLine => line.type === "turn_context",
  );
  const ancestors = lineage
    .slice(0, -1)
    .map((rollout) => ({ file: basename(rollout.path), meta: rollout.meta }));
  const extension: TrajectoryExtension = {
    harness: { name: HARNESS_NAME, version: meta.cli_version },
    rollout: compact({
      file: basename(path),
      meta: leaf.meta,
      lines: context,
      ancestors: ancestors.length === 0 ? undefined : ancestors,
    }),
  };
  // A rollout with no turn context and no provider names no model; an empty record would be one the walk refuses.
  const model = compact({
    name: lastTurn?.payload.model,
    provider: providerOf(meta, leaf.lines),
  });
  const trajectory: TrajectoryWithSteps = {
    type: "trajectory",
    session_id: meta.id,
    trajectory_id: meta.id,
    trajectory: compact({
      agent: compact({
        name: HARNESS_NAME,
        version: meta.cli_version,
        model: Object.keys(model).length === 0 ? undefined : model,
        system_instructions: meta.base_instructions?.text,
      }),
      start_time: first.meta.payload.timestamp,
    }),
    steps,
  };

  const document: AtifTrajectory = {
    meta: { schema_version: ATIF_SCHEMA_VERSION, document_type: "trajectories" },
    // The session record declares nothing the file derives (its times and rollup); this plug-in maps no rollout
    // field to the rest of it.
    sessions: [{ type: "session", session_id: meta.id, session: {} }],
    trajectories: [trajectory],
    extensions: [
      {
        type: "extension",
        trajectory_id: meta.id,
        extension: {
          namespace: VERBATIM_EXTENSION_NAMESPACE,
          data: extension as unknown as JsonObject,
        },
      },
    ],
  };

  const writtenBy = [...new Set(lineage.map((rollout) => rollout.meta.payload.cli_version))];

  return { trajectory: document, blobs: walk.blobs as Blobs, writtenBy };
}

/**
 * The thread under `home` with `id` as one document, read from its newest rollout and the lineage behind it, or
 * nothing when the home holds no rollout for it yet.
 *
 * @throws {Error} the sessions directory or the rollout cannot be read for a reason other than absence, or a
 * line of a rollout is out of its shape
 */
export async function readSession(home: string, id: string): Promise<SessionDocument | undefined> {
  const path = locate(home, id);

  return isPresent(path) ? read(path) : undefined;
}
