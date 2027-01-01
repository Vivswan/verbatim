// One Codex thread into an ATIF v2 document with nothing dropped: its rollout, behind it the retained prefix of
// each rollout a header's `history_base` names (a reverted thread's lineage), read as one run of lines. A message
// item is a step, a reasoning item a part, a call an action with its output where one exists, a harness control
// (ITEM_KINDS) a bare step, and the model's other kinds ride on the response with no part; each keeps its line's
// envelope under the verbatim namespace, and every other line rides on the trajectory's extension record in file
// order, so the writer can put the files back as they were. One model response is one agent step: its items run
// until an output arrives, and the next assistant-side item after an output opens the next step. The lines come
// parsed and checked from rollout.ts.
// A response's last item's status is the step's stop reason and the last turn's end event the trajectory's status
// and error, in ATIF's words by the end-state table (harness/end-state.ts).

import { basename } from "node:path";
import { pick } from "es-toolkit";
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
import type { SessionDocument } from "../../contract/records/records.ts";
import { blockKind } from "../harness/blocks.ts";
import { type ItemEnd, itemStatusOf, stopReasonOf, turnEndOf } from "../harness/end-state.ts";
import {
  type ActionExtension,
  type AdditionalToolsItem,
  type AgentMessageItem,
  type BodyLine,
  type CallItem,
  type CompactedLine,
  type CompactionExtension,
  type ConfigurationUpdateItem,
  type ContextLine,
  type CustomToolCallOutputItem,
  type FunctionCallOutputItem,
  HARNESS_NAME,
  type InjectedKind,
  type KeptItem,
  type KeptUsage,
  type MessageContentPart,
  type MessageItem,
  MODEL_PROVIDER,
  type PartExtension,
  type ReasoningItem,
  type ResponseItem,
  type ResponseItemLine,
  type Rollout,
  type SessionMetaLine,
  type StepExtension,
  type TokenUsageLine,
  type ToolSearchOutputItem,
  type TrajectoryExtension,
  type TurnContextLine,
} from "../harness/records.ts";
import { readLineage, refusal } from "../store/rollout.ts";
import {
  actionKeysOf,
  actionRuleOf,
  callIdOf,
  exitedNonZero,
  imageSourceOf,
  isBareItem,
  isCallKind,
  type PairKey,
  pairKeyOf,
  providerOf,
  searchOutputReading,
} from "../store/util.ts";
import { locate } from "./locate.ts";
import { resumedCwd } from "./snapshot.ts";

const SOURCE_BY_ROLE: Readonly<Record<MessageItem["role"], StepSource>> = {
  developer: "system",
  user: "user",
  assistant: "agent",
};
const PARAGRAPH = "\n\n";

type OutputItem = FunctionCallOutputItem | CustomToolCallOutputItem;

/** A harness-side item the reader gives a bare step (a `control` in ITEM_KINDS). */
type BareItem = AdditionalToolsItem | ConfigurationUpdateItem | AgentMessageItem;

/** An item of the model's response that is no message: a reasoning part, a call, or a kind carried with no part. */
type AssistantItem = Exclude<
  ResponseItem,
  MessageItem | OutputItem | ToolSearchOutputItem | BareItem
>;

/** A call the open step made, its output still to come; `pair` is what an output must carry to answer it, none for a call Codex pairs nothing with. */
interface OpenAction {
  readonly action: Mutable<Action>;
  readonly extension: ActionExtension;
  readonly pair?: PairKey;
  output?: KeptItem;
}

/** An agent step as it accumulates: one response's items, then the outputs of the calls it made; `answered` once an output arrived. */
interface OpenStep {
  readonly start_time: string;
  readonly items: KeptItem[];
  readonly content: ContentPart[];
  readonly actions: OpenAction[];
  end_time: string;
  answered: boolean;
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

// The text is the content joined, else the summary joined, a summary alone meaning summarized (a content the
// serializer wrote as null or left out alike); the kept item holds the lists themselves, which go back as they
// were while the part reads back to them.
function reasoningPart(item: ReasoningItem, index: number): ReasoningPart {
  const summary = item.summary.map((part) => part.text).join(PARAGRAPH);
  const content = item.content ?? undefined;
  const text = content === undefined ? summary : content.map((p) => p.text).join(PARAGRAPH);
  const extension: PartExtension = { item: index };

  return {
    type: "reasoning",
    reasoning: compact({
      text,
      summarized: content === undefined ? true : undefined,
      signature: item.encrypted_content ?? undefined,
    }),
    extensions: under(extension),
  };
}

// A call's arguments: a function call's as the object its text encodes, text that encodes an empty object, or no
// object at all, reading as none, since the file spells none and an empty object alike (the text stays in the
// kept item); a custom call's input under `input`; a local shell call's exec action and a web search's action on
// the keys the pinned structs declare (actionKeysOf), a web search without one reading as none.
function argumentsOf(item: CallItem): JsonObject | undefined {
  if (item.type === "custom_tool_call") return { input: item.input };
  if (item.type !== "function_call") {
    const action = item.action as unknown as JsonObject | undefined;

    return action === undefined
      ? undefined
      : (pick(action, actionKeysOf(item.type, action)) as JsonObject);
  }

  const parsed = parsedObject(item.arguments);

  return parsed === undefined || Object.keys(parsed).length === 0 ? undefined : parsed;
}

// The action's name: the tool's for a function or custom call, the Responses tool type (ITEM_KINDS) for a kind
// that names none.
function nameOf(item: CallItem): string {
  if (item.type === "function_call" || item.type === "custom_tool_call") return item.name;

  return actionRuleOf(item.type)?.actionName ?? item.type;
}

function openAction(line: ResponseItemLine, item: CallItem, index: number, id: string): OpenAction {
  const extension: ActionExtension = { item: index };

  return {
    action: compact({
      action_id: id,
      name: nameOf(item),
      arguments: argumentsOf(item),
      start_time: line.timestamp,
    }),
    extension,
    pair: pairKeyOf(item as unknown as JsonObject),
  };
}

function isCallItem(item: AssistantItem): item is CallItem {
  return isCallKind(item.type);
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
    answered: false,
  };
}

// How the item at `index` ends its response: a message by its status, a call (an item an action of the step was
// opened from) by its status or as a call, an item of another kind, a reasoning item say, with none.
function itemEnd(open: OpenStep, index: number, item: JsonObject): ItemEnd {
  if (item.type === "message") return "message";
  if (open.actions.some((action) => action.extension.item === index)) return "call";

  return "none";
}

// The response's end is its last item's, by the kind of item it is.
function lastStopReason(open: OpenStep): string | undefined {
  const last = open.items.length - 1;
  const item = open.items[last]?.item;
  if (item === undefined) return undefined;

  return stopReasonOf(itemStatusOf(item), itemEnd(open, last, item));
}

function closedStep(open: OpenStep): Step {
  return compact({
    source: "agent",
    start_time: open.start_time,
    end_time: open.end_time,
    model: open.usage?.payload.model === undefined ? undefined : { name: open.usage.payload.model },
    content: open.content.length === 0 ? undefined : open.content,
    actions: open.actions.length === 0 ? undefined : open.actions.map(closedAction),
    stop_reason: lastStopReason(open),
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

// A reasoning item is a part, a call an action with its marker, and any other kind of the model's (a tool
// search, an image generation, a compaction) a kept item with no part, which the writer puts back as read.
function addAssistantItem(
  where: string,
  open: OpenStep,
  line: ResponseItemLine,
  item: AssistantItem,
  writtenBy: string,
): void {
  const index = open.items.length;
  open.end_time = line.timestamp;
  open.items.push(kept(line));
  if (item.type === "reasoning") {
    open.content.push(reasoningPart(item, index));
    return;
  }
  if (!isCallItem(item)) return;

  const id = callIdOf(item as unknown as JsonObject);
  if (id === undefined) {
    const fields = actionRuleOf(item.type)?.actionId.join(" or ") ?? "id";
    throw refusal(
      where,
      `a ${item.type} with no string in ${fields}, so nothing names its action`,
      writtenBy,
    );
  }

  open.content.push({ type: "action", action_id: id });
  open.actions.push(openAction(line, item, index, id));
}

// A tool search's output the harness ran (its pair key, `PairKey::Search` in `normalize.rs`) answers the tool
// search call of the open response that carries its call id and closes the response as an output does; one no
// open call carries is refused as a function output no call made is. One the provider ran (`execution` server,
// which `orphan_outputs` leaves alone whatever its id), or one with no call id, is one more item of the model's,
// joining the open response or opening the next as any response item does.
function carryToolSearchOutput(
  where: string,
  walk: { open: OpenStep | undefined; response(line: ResponseItemLine): OpenStep },
  line: ResponseItemLine,
  item: ToolSearchOutputItem,
  writtenBy: string,
): void {
  const reading = searchOutputReading(item as unknown as JsonObject, walk.open?.items ?? []);
  if (reading === "carried") {
    const open = walk.response(line);
    open.items.push(kept(line));
    open.end_time = line.timestamp;
    return;
  }

  const open = walk.open;
  if (open === undefined || reading !== "paired") {
    throw refusal(
      where,
      `a tool search output for call "${item.call_id}", which no open response made`,
      writtenBy,
    );
  }

  open.items.push(kept(line));
  open.answered = true;
  open.end_time = line.timestamp;
}

function attachOutput(
  where: string,
  open: OpenStep | undefined,
  line: ResponseItemLine,
  item: OutputItem,
  blobs: Map<Sha256Urn, Uint8Array>,
  writtenBy: string,
): void {
  // An output answers the call of its own pairing under its call id, as Codex pairs them (`PairKey`).
  const key = pairKeyOf(item as unknown as JsonObject);
  const call = open?.actions.find(
    (candidate) => candidate.pair?.kind === key?.kind && candidate.pair?.id === key?.id,
  );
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
  open.answered = true;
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
    } else if (item.type === "tool_search_output") {
      const walk = { open: this.#open, response: (own: ResponseItemLine) => this.#response(own) };
      carryToolSearchOutput(where, walk, line, item, writtenBy);
    } else if (item.type === "message" && item.role !== "assistant") {
      this.close();
      this.steps.push(messageStep(line, item, this.#baseText, this.blobs));
    } else if (item.type === "message") {
      addAssistantMessage(this.#response(line), line, item, this.blobs);
    } else if (isBareItem(item)) {
      this.close();
      this.steps.push(bareStep(line));
    } else {
      addAssistantItem(where, this.#response(line), line, item, writtenBy);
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
    const answered = this.#open?.answered ?? false;
    const counted = this.#open?.metrics !== undefined;
    if (this.#open === undefined || answered || counted) {
      this.close();
      this.#open = openStep(line);
    }

    return this.#open;
  }
}

/**
 * The provider the trajectory names: the one the thread resumes under (`providerOf`), except the launcher's own
 * name under a header naming none, which is the writer's fill and reads back as none. The writer leaves the
 * header's optional `model_provider` out for a trajectory naming no provider, while each settings event's
 * `model_provider_id` is required and gets the launcher's name. Codex's own recorder always writes the header's,
 * so its absence is the writer's mark. Another name under such a header is a provider the thread was moved under,
 * which Codex resumes under (GAPS `model-provider`).
 */
function namedProvider(
  meta: SessionMetaLine["payload"],
  lines: readonly BodyLine[],
): string | undefined {
  const provider = providerOf(meta, lines);

  return meta.model_provider === undefined && provider === MODEL_PROVIDER ? undefined : provider;
}

/**
 * Read a rollout file, with the lineage its header names before it, into a session document: one session, one
 * trajectory, one extension record, and the bytes of every image the thread carried inline, by digest. The
 * thread starts where its oldest rollout did; its agent, model and base instructions are the leaf's, which Codex
 * resumes under, and its cwd the one Codex resumes under (resumedCwd), the trajectory's one environment; no line
 * records an os or the thread's shell.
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
  const lines = lineage.flatMap((rollout) => rollout.lines);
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
    provider: namedProvider(meta, leaf.lines),
  });
  // The last turn's end, where the event lines close one; a turn still open leaves the status to the file.
  const end = turnEndOf(context);
  const trajectory: TrajectoryWithSteps = {
    type: "trajectory",
    session_id: meta.id,
    trajectory_id: meta.id,
    trajectory: compact({
      status: end?.status,
      error: end?.error,
      agent: compact({
        name: HARNESS_NAME,
        version: meta.cli_version,
        model: Object.keys(model).length === 0 ? undefined : model,
        system_instructions: meta.base_instructions?.text,
      }),
      environments: [{ cwd: resumedCwd(meta, lines) }],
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
