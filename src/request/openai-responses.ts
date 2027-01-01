// OpenAI Responses, POST /v1/responses. `instructions` is the system prompt; `input` is a flat list of items, and
// each item is one neutral message: a message item by its role, a function_call or reasoning item an assistant
// message, a function_call_output item a user message. An item of a kind the neutral form lacks is an opaque part
// from the `input` list; a content part of such a kind is an opaque part with no list named.
import { isJsonObject, type JsonObject, type JsonValue } from "../shared/json.ts";
import {
  type Dialect,
  type Extras,
  type HarnessId,
  type Head,
  type ImagePart,
  type Message,
  type Metrics,
  type OpaquePart,
  type Params,
  type Part,
  type ReasoningParams,
  type ReasoningPart,
  type Request,
  type ResultPart,
  type Role,
  type SiteFinder,
  systemText,
  type TextPart,
  type Tool,
  type ToolCallPart,
  type ToolResultPart,
  type WireSite,
  withExtras,
} from "./records.ts";
import {
  argumentsText,
  bareText,
  compact,
  hasExtras,
  imageUrl,
  neutralRole,
  ownDialect,
  parseOpenaiUsage,
  partGroups,
  partRuns,
  readArguments,
  readImageSource,
  renderOpenaiUsage,
  requiredContent,
  takeRetained,
  takeRole,
  type UsageKeys,
  WireReader,
  wire,
} from "./util.ts";

const NAME = "openai-responses";
/** The item a custom tool's call is (a tool sent with a `format`, a grammar or free text), its input the text the model wrote, and the item its output comes back as. */
export const CUSTOM_TOOL_CALL = "custom_tool_call";
const CUSTOM_TOOL_CALL_OUTPUT = "custom_tool_call_output";
const BASE = "/v1";
const PATH = `${BASE}/responses`;
const CONTENT_TYPE = "application/json";
const INPUT_SLOT = "input";
const TEXT_PART_TYPES = new Set(["input_text", "output_text"]);
const TEXT_TYPE_BY_ROLE: Readonly<Record<Role, string>> = {
  user: "input_text",
  assistant: "output_text",
};
const USAGE_KEYS: UsageKeys = {
  input: "input_tokens",
  output: "output_tokens",
  inputDetails: "input_tokens_details",
  outputDetails: "output_tokens_details",
};

type ContentPart = TextPart | ImagePart | OpaquePart;

type ItemPart = ToolCallPart | ToolResultPart | ReasoningPart | OpaquePart;

/** One input item's place: its message, the part indices it holds, and whether it is a message item of content parts. */
interface InputItem {
  readonly message: number;
  readonly parts: readonly number[];
  readonly content: boolean;
}

// A part of a kind with no neutral form (a file, an image by file id, a refusal) is carried whole in its place.
function parseContentPart(value: JsonValue): ResultPart {
  if (!isJsonObject(value)) throw new Error("content: each part must be an object");

  const read = new WireReader(value, `${String(value.type)} part`);
  if (typeof value.type === "string" && TEXT_PART_TYPES.has(value.type)) {
    return withExtras({ type: "text", text: read.string("text") }, read.rest());
  }

  if (value.type !== "input_image" || value.image_url === undefined || value.image_url === null) {
    return { type: "opaque", body: value };
  }

  read.skip("type");
  const source = readImageSource(read, "image_url");

  return withExtras({ type: "image", source }, read.rest());
}

function parseMessageItem(read: WireReader): Message {
  const role = neutralRole(read);
  const parts = requiredContent(read, "content", parseContentPart);

  return withExtras({ role, parts }, read.rest());
}

function parseFunctionCall(read: WireReader): Message {
  read.skip("type");
  const id = read.string("call_id");
  const name = read.string("name");
  const call: ToolCallPart = withExtras(
    { type: "tool_call", id, name, ...readArguments(read, id) },
    read.rest(),
  );

  return { role: "assistant", parts: [call] };
}

// A custom tool's call carries its input as the text the model wrote, never an object: the text is the call's
// arguments as the Responses shape sends them, and the item's type stays in the extras so it renders back as custom.
function parseCustomToolCall(read: WireReader): Message {
  const id = read.string("call_id");
  const name = read.string("name");
  const arguments_text = read.string("input");
  const call: ToolCallPart = withExtras(
    { type: "tool_call", id, name, arguments_text },
    read.rest(),
  );

  return { role: "assistant", parts: [call] };
}

// A function call's output and a custom tool call's output read the same way; the custom one keeps its type in the
// extras, the function one drops it as the default.
function parseToolCallOutput(read: WireReader, custom: boolean): Message {
  if (!custom) read.skip("type");
  const call_id = read.string("call_id");
  const parts = requiredContent(read, "output", parseContentPart);
  const result: ToolResultPart = withExtras({ type: "tool_result", call_id, parts }, read.rest());

  return { role: "user", parts: [result] };
}

// A summary of exactly one summary_text with text is the reasoning text, and render rebuilds it from the text.
// Any other summary stays whole in the extras; its texts joined by a blank line stand in as the neutral text.
function isSoleSummaryText(entries: readonly JsonValue[]): boolean {
  const [only] = entries;
  if (entries.length !== 1 || !isJsonObject(only)) return false;

  return (
    only.type === "summary_text" &&
    typeof only.text === "string" &&
    only.text !== "" &&
    Object.keys(only).length === 2
  );
}

// The text a summary stands for: its entries' texts joined by a blank line.
function summaryText(summary: readonly JsonValue[]): string {
  return summary
    .map((entry) => (isJsonObject(entry) && typeof entry.text === "string" ? entry.text : ""))
    .join("\n\n");
}

function parseReasoning(read: WireReader): Message {
  read.skip("type");
  const summary = read.peek("summary");
  if (!Array.isArray(summary)) throw new Error("reasoning: summary must be a list");

  if (isSoleSummaryText(summary)) read.skip("summary");

  const text = summaryText(summary);
  const signature = read.optionalString("encrypted_content");
  const part: ReasoningPart = withExtras(
    compact({ type: "reasoning", text, signature }),
    read.rest(),
  );

  return { role: "assistant", parts: [part] };
}

function parseItem(value: JsonValue): Message {
  if (!isJsonObject(value)) throw new Error("input: each item must be an object");

  const read = new WireReader(value, `${String(value.type ?? "message")} item`);
  switch (value.type) {
    case undefined:
    case "message":
      return parseMessageItem(read);
    case "function_call":
      return parseFunctionCall(read);
    case CUSTOM_TOOL_CALL:
      return parseCustomToolCall(read);
    case "function_call_output":
      return parseToolCallOutput(read, false);
    case CUSTOM_TOOL_CALL_OUTPUT:
      return parseToolCallOutput(read, true);
    case "reasoning":
      return parseReasoning(read);
    default:
      return { role: "assistant", parts: [{ type: "opaque", body: value, slot: INPUT_SLOT }] };
  }
}

// A string input is the one-message shorthand: it parses as that message and stays in the extras as the spelling,
// which render reuses while the messages still read as that one bare user text.
function parseInput(read: WireReader): readonly Message[] | undefined {
  const input = read.peek("input");
  if (input === null) throw new Error("request body: input must be text or a list");

  if (typeof input === "string") return [{ role: "user", parts: [{ type: "text", text: input }] }];

  return read.optionalList("input")?.map(parseItem);
}

function parseTool(value: JsonValue): Tool {
  if (!isJsonObject(value)) throw new Error("tools: each tool must be an object");

  if (value.type !== "function") return { type: "opaque", body: value };

  const read = new WireReader(value, "tool");
  read.skip("type");
  const name = read.string("name");
  const description = read.optionalString("description");
  const parameters = read.optionalObject("parameters");

  return withExtras(compact({ type: "function", name, description, parameters }), read.rest());
}

function parseReasoningParams(value: JsonObject | undefined): ReasoningParams | undefined {
  if (value === undefined) return undefined;

  const read = new WireReader(value, "reasoning");
  const effort = read.optionalString("effort");

  return withExtras(compact({ effort }), read.rest());
}

function parseParams(read: WireReader): Params {
  const max_tokens = read.optionalNumber("max_output_tokens");
  const temperature = read.optionalNumber("temperature");
  const stream = read.optionalBoolean("stream");
  const reasoning = parseReasoningParams(read.optionalObject("reasoning"));

  return withExtras(compact({ max_tokens, temperature, stream, reasoning }), read.rest());
}

function parse(value: unknown, harness: HarnessId, head: Head): Request {
  const read = new WireReader(value, "request body");
  const model = read.string("model");
  const instructions = read.optionalString("instructions");
  const system = instructions === undefined ? undefined : [{ text: instructions }];
  const tools = read.optionalList("tools")?.map(parseTool);
  const messages = parseInput(read);

  return compact({
    harness,
    dialect: NAME,
    query: head.query,
    headers: head.headers,
    model,
    system,
    tools,
    messages,
    params: parseParams(read),
  });
}

// A text part parsed from the wire keeps its own text type; one a caller built takes the type its side sends.
function renderContentPart(part: ContentPart, role: Role): JsonObject {
  if (part.type === "opaque") return part.body;

  if (part.type === "image") {
    const [image_url, extras] = imageUrl(part.source, part.extras, "image_url");

    return wire({ type: "input_image", image_url }, extras);
  }

  const [kept, extras] = takeRetained(
    part.extras,
    "type",
    (value) => typeof value === "string" && TEXT_PART_TYPES.has(value),
  );
  const type = typeof kept === "string" ? kept : TEXT_TYPE_BY_ROLE[role];

  return wire({ type, text: part.text }, extras);
}

function renderContent(parts: readonly ContentPart[], role: Role): JsonValue {
  return bareText(parts) ?? parts.map((part) => renderContentPart(part, role));
}

function isContentPart(part: Part): part is ContentPart {
  if (part.type === "text" || part.type === "image") return true;

  return part.type === "opaque" && part.slot === undefined;
}

function isItemPart(part: Part): part is ItemPart {
  if (part.type === "tool_call" || part.type === "tool_result" || part.type === "reasoning")
    return true;

  return part.type === "opaque" && part.slot === INPUT_SLOT;
}

// A summary kept whole in the extras is written back while it still reads as the part's text; once a caller changed
// the text, the summary is rebuilt from it.
function renderReasoning(part: ReasoningPart): JsonObject {
  const [kept, extras] = takeRetained(
    part.extras,
    "summary",
    (value) => Array.isArray(value) && summaryText(value) === part.text,
  );
  const rebuilt = part.text === "" ? [] : [{ type: "summary_text", text: part.text }];

  return wire(
    { type: "reasoning", summary: kept ?? rebuilt, encrypted_content: part.signature },
    extras,
  );
}

function renderResultPart(part: ResultPart): JsonObject {
  return renderContentPart(part, "user");
}

// The output is required: a result a caller built with no parts writes empty text. The result of a custom tool's
// call, whose extras keep the type, renders as the custom output item.
function renderToolResult(part: ToolResultPart): JsonObject {
  const output =
    part.parts === undefined ? "" : (bareText(part.parts) ?? part.parts.map(renderResultPart));
  const type =
    part.extras?.type === CUSTOM_TOOL_CALL_OUTPUT
      ? CUSTOM_TOOL_CALL_OUTPUT
      : "function_call_output";

  return wire({ type, call_id: part.call_id, output }, part.extras);
}

// A call whose extras keep the custom type renders as the custom item, its text as `input`; any other as a function
// call with its arguments text.
function renderToolCall(part: ToolCallPart): JsonObject {
  const [text, extras] =
    part.arguments_text === undefined
      ? argumentsText(part.arguments, part.extras)
      : [part.arguments_text, part.extras ?? {}];
  if (extras.type === CUSTOM_TOOL_CALL) {
    return wire({ type: CUSTOM_TOOL_CALL, call_id: part.id, name: part.name, input: text }, extras);
  }

  return wire(
    { type: "function_call", call_id: part.id, name: part.name, arguments: text },
    extras,
  );
}

function renderItem(part: ItemPart): JsonObject {
  switch (part.type) {
    case "tool_call":
      return renderToolCall(part);
    case "tool_result":
      return renderToolResult(part);
    case "reasoning":
      return renderReasoning(part);
    case "opaque":
      return part.body;
  }
}

// Consecutive content parts form one message item carrying the message's extras; every other part is an item of
// its own, and a part from another provider's list is refused by name. A message with no parts is still a message
// item with an empty content list.
function renderMessage(message: Message): JsonObject[] {
  const [role, extras] = takeRole(message.extras, message.role);
  const items: JsonObject[] = [];
  for (const run of partRuns(message.parts, isContentPart)) {
    if (run.kind === "run") {
      items.push(wire({ role, content: renderContent(run.parts, message.role) }, extras));
      continue;
    }

    const { part } = run;
    if (!isItemPart(part)) throw new Error(`responses: a ${part.type} part has no place in input`);

    items.push(renderItem(part));
  }

  if (message.parts.length === 0) items.push(wire({ role, content: [] }, extras));

  return items;
}

function isBareUserText(messages: readonly Message[] | undefined, text: string): boolean {
  const [only] = messages ?? [];
  if (messages?.length !== 1 || only === undefined || only.role !== "user") return false;

  return !hasExtras(only) && bareText(only.parts) === text;
}

// The string input kept in the extras is written back while the messages still read as that one bare user text;
// otherwise the messages render as the item list.
function renderInput(request: Request): [JsonValue | undefined, Extras] {
  const [kept, extras] = takeRetained(
    request.params.extras,
    "input",
    (value) => typeof value === "string" && isBareUserText(request.messages, value),
  );
  if (kept !== undefined) return [kept, extras];

  return [request.messages?.flatMap(renderMessage), extras];
}

function renderTool(tool: Tool): JsonObject {
  if (tool.type === "opaque") return tool.body;

  return wire(
    {
      type: "function",
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
    tool.extras,
  );
}

function renderReasoningParams(reasoning: ReasoningParams | undefined): JsonObject | undefined {
  if (reasoning === undefined) return undefined;

  return wire({ effort: reasoning.effort }, reasoning.extras);
}

// The items as renderMessage lays a message out: one per run of content parts, one per other part, one for a
// message with no parts.
function itemsOf(request: Request): InputItem[] {
  return (request.messages ?? []).flatMap((message, index) => {
    const groups = partGroups(message.parts, isContentPart);
    if (groups.length === 0) return [{ message: index, parts: [], content: true }];

    return groups.map((group) => ({
      message: index,
      parts: group.map((entry) => entry.index),
      content: group.every((entry) => isContentPart(entry.part)),
    }));
  });
}

// `input` as a bare string (the one user text the extras keep it as) is message 0's one part.
function bareInputSite(request: Request): WireSite | undefined {
  const kept = request.params.extras?.input;
  const bare = typeof kept === "string" && isBareUserText(request.messages, kept);

  return bare ? { kind: "message", message: 0, part: 0 } : undefined;
}

// An item that is one part (a call, an output, a reasoning) is that part whatever its key; a message item's
// `content` reaches the part at that index, `content` whole the one text part the wire spells as a bare string,
// and a content list whole or any other key (the role, the id) the message.
function itemSite(
  request: Request,
  item: InputItem,
  field: string | number | undefined,
  inner: string | number | undefined,
): WireSite | undefined {
  if (!item.content) return { kind: "message", message: item.message, part: item.parts[0] };
  if (field !== "content") return { kind: "message", message: item.message };
  if (typeof inner === "number") {
    const part = item.parts[inner];

    return part === undefined ? undefined : { kind: "message", message: item.message, part };
  }

  const parts = request.messages?.[item.message]?.parts ?? [];
  const bare = bareText(item.parts.flatMap((at) => parts[at] ?? [])) !== undefined;

  return { kind: "message", message: item.message, part: bare ? item.parts[0] : undefined };
}

// `instructions` is the blocks joined, so it names a block only where there is one. The layout is read once per
// request.
function sites(request: Request): SiteFinder {
  const items = itemsOf(request);

  return (keys) => {
    const [top, index, field, inner] = keys;
    if (top === "instructions") {
      return { kind: "system", block: request.system?.length === 1 ? 0 : undefined };
    }
    if (top !== "input") return undefined;
    if (typeof index !== "number") return bareInputSite(request);

    const item = items[index];

    return item === undefined ? undefined : itemSite(request, item, field, inner);
  };
}

function render(request: Request): JsonObject {
  ownDialect(request, NAME);
  const { params } = request;
  const [input, extras] = renderInput(request);

  return wire(
    {
      model: request.model,
      max_output_tokens: params.max_tokens,
      temperature: params.temperature,
      stream: params.stream,
      reasoning: renderReasoningParams(params.reasoning),
      instructions: request.system === undefined ? undefined : systemText(request),
      tools: request.tools?.map(renderTool),
      input,
    },
    extras,
  );
}

function parseUsage(value: unknown): Metrics {
  return parseOpenaiUsage(value, USAGE_KEYS);
}

function renderUsage(metrics: Metrics): JsonObject {
  return renderOpenaiUsage(metrics, USAGE_KEYS);
}

/** The OpenAI Responses dialect. */
export const openaiResponses: Dialect<typeof NAME> = {
  name: NAME,
  base: BASE,
  path: PATH,
  contentType: CONTENT_TYPE,
  parse,
  render,
  sites,
  parseUsage,
  renderUsage,
};
