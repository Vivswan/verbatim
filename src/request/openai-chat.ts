// OpenAI Chat Completions, POST /v1/chat/completions. The leading system or developer messages made of text are the
// system prompt, one block each; a tool message is a user message holding one tool result; an assistant message's
// tool_calls are its tool call parts. A neutral reasoning part has no spelling here and is left out of a rendered
// assistant message.
import { isJsonObject, type JsonObject, type JsonValue } from "../shared/json.ts";
import {
  type Dialect,
  type HarnessId,
  type Head,
  type ImagePart,
  type Message,
  type Metrics,
  type OpaquePart,
  type Params,
  type Part,
  type ReasoningParams,
  type Request,
  type ResultPart,
  type Role,
  type SiteFinder,
  type SystemBlock,
  type TextPart,
  type Tool,
  type ToolCallPart,
  type ToolResultPart,
  type WireSite,
  withExtras,
} from "./records.ts";
import {
  argumentsText,
  argumentsTextRefusal,
  bareText,
  compact,
  imageUrl,
  isInstructionRole,
  nestedRest,
  neutralRole,
  ownDialect,
  parseOpenaiUsage,
  partGroups,
  partRuns,
  readArguments,
  readImageSource,
  renderOpenaiUsage,
  requiredContent,
  splitExtras,
  takeRetained,
  takeRole,
  type UsageKeys,
  WireReader,
  wire,
} from "./util.ts";

const NAME = "openai-chat";
const BASE = "/v1";
const PATH = `${BASE}/chat/completions`;
const CONTENT_TYPE = "application/json";
const TOOL_CALLS_SLOT = "tool_calls";
const USAGE_KEYS: UsageKeys = {
  input: "prompt_tokens",
  output: "completion_tokens",
  inputDetails: "prompt_tokens_details",
  outputDetails: "completion_tokens_details",
};

type ContentPart = TextPart | ImagePart | OpaquePart;

/**
 * One wire message's place: a system block, or a message with the part indices its content and its tool calls
 * hold, or a tool message, whose every block is the one result part it renders.
 */
type WireEntry =
  | { readonly kind: "system"; readonly block: number }
  | {
      readonly kind: "message";
      readonly message: number;
      readonly content: readonly number[];
      readonly calls: readonly number[];
    }
  | { readonly kind: "result"; readonly message: number; readonly part: number };

/** A message entry's place with the part indices its content and its tool calls hold. */
type MessageEntry = Extract<WireEntry, { readonly kind: "message" }>;

function parseContentPart(value: JsonValue): ResultPart {
  if (!isJsonObject(value)) throw new Error("content: each part must be an object");

  const read = new WireReader(value, `${String(value.type)} part`);
  if (value.type === "text")
    return withExtras({ type: "text", text: read.string("text") }, read.rest());

  if (value.type !== "image_url") return { type: "opaque", body: value };

  read.skip("type");
  const image = new WireReader(read.object("image_url"), "image_url");
  const source = readImageSource(image, "url");

  return withExtras({ type: "image", source }, nestedRest(read, "image_url", image));
}

// Assistant content is optional and nullable, text or parts: a null is no text and stays in the extras, and so does
// an empty list, since the message's parts cannot mark one present. An image part has no place in it.
function parseAssistantContent(read: WireReader): readonly ResultPart[] {
  const content = read.peek("content");
  const parts =
    typeof content === "string"
      ? [{ type: "text", text: read.string("content") } as const]
      : read.listOrExtra("content").map(parseContentPart);
  if (parts.some((part) => part.type === "image")) {
    throw new Error("assistant message: an image_url part has no place in assistant content");
  }

  return parts;
}

// Function content is required and is text or null; a null is no text and stays in the extras.
function parseFunctionContent(read: WireReader): readonly ResultPart[] {
  const content = read.peek("content");
  if (content === undefined) throw new Error("function message: content is required");

  if (content === null) return [];

  return [{ type: "text", text: read.string("content") }];
}

function parseContentFor(
  read: WireReader,
  wireRole: JsonValue | undefined,
  role: Role,
): readonly ResultPart[] {
  if (wireRole === "function") return parseFunctionContent(read);

  if (role === "assistant") return parseAssistantContent(read);

  return requiredContent(read, "content", parseContentPart);
}

function parseToolCall(value: JsonValue): ToolCallPart | OpaquePart {
  if (!isJsonObject(value)) throw new Error("tool_calls: each call must be an object");

  if (value.type !== "function") return { type: "opaque", body: value, slot: TOOL_CALLS_SLOT };

  const read = new WireReader(value, "tool call");
  const id = read.string("id");
  read.skip("type");
  const call = new WireReader(read.object("function"), `tool call ${id}`);
  const name = call.string("name");
  const arguments_ = readArguments(call, id);
  if (arguments_.arguments_text !== undefined) throw argumentsTextRefusal("chat", id);

  return withExtras(
    { type: "tool_call", id, name, ...arguments_ },
    nestedRest(read, "function", call),
  );
}

function parseToolMessage(read: WireReader): Message {
  read.skip("role");
  const call_id = read.string("tool_call_id");
  const parts = requiredContent(read, "content", parseContentPart);
  const result: ToolResultPart = withExtras({ type: "tool_result", call_id, parts }, read.rest());

  return { role: "user", parts: [result] };
}

function parseMessage(value: JsonValue): Message {
  const read = new WireReader(value, "message");
  const wireRole = read.peek("role");
  if (wireRole === "tool") return parseToolMessage(read);

  const role = neutralRole(read);
  const parts: Part[] = [...parseContentFor(read, wireRole, role)];
  if (role === "assistant") parts.push(...read.listOrExtra("tool_calls").map(parseToolCall));

  return withExtras({ role, parts }, read.rest());
}

// The text a content list stands for: its parts' texts joined by a blank line.
function contentText(content: readonly JsonValue[]): string {
  return content
    .map((part) => (isJsonObject(part) && typeof part.text === "string" ? part.text : ""))
    .join("\n\n");
}

/** Whether a content list kept on a system block still spells the block's text, so render writes it back. */
export function spellsBlockText(content: JsonValue, text: string): boolean {
  return Array.isArray(content) && contentText(content) === text;
}

// One block per message. A developer message keeps its role in the extras, and render writes system unless the
// extras say otherwise. A content list stays whole in the extras as the spelling, its texts joined as the block's
// text, so the message boundary and each part's own keys survive.
function parseSystemMessage(value: JsonValue): SystemBlock {
  const read = new WireReader(value, "system message");
  if (read.peek("role") === "system") read.skip("role");

  const content = read.peek("content");
  const text = Array.isArray(content) ? contentText(content) : read.string("content");

  return withExtras({ text }, read.rest());
}

function isTextPart(value: JsonValue): boolean {
  return isJsonObject(value) && value.type === "text" && typeof value.text === "string";
}

// A leading system or developer message made of text is part of the system prompt; one with any other content
// stays a message, its role in the extras, so nothing it carries is reshaped.
function isSystemPrompt(value: JsonValue): boolean {
  if (!isJsonObject(value) || !isInstructionRole(value.role)) {
    return false;
  }

  if (typeof value.content === "string") return true;

  return (
    Array.isArray(value.content) && value.content.length > 0 && value.content.every(isTextPart)
  );
}

function parseTool(value: JsonValue): Tool {
  if (!isJsonObject(value)) throw new Error("tools: each tool must be an object");

  if (value.type !== "function") return { type: "opaque", body: value };

  const read = new WireReader(value, "tool");
  read.skip("type");
  const fn = new WireReader(read.object("function"), "tool function");
  const name = fn.string("name");
  const description = fn.optionalString("description");
  const parameters = fn.optionalObject("parameters");

  return withExtras(
    compact({ type: "function", name, description, parameters }),
    nestedRest(read, "function", fn),
  );
}

function parseParams(read: WireReader): Params {
  const max_tokens = read.optionalNumber("max_completion_tokens");
  const temperature = read.optionalNumber("temperature");
  const stream = read.optionalBoolean("stream");
  const effort = read.optionalString("reasoning_effort");
  const reasoning: ReasoningParams | undefined = effort === undefined ? undefined : { effort };

  return withExtras(compact({ max_tokens, temperature, stream, reasoning }), read.rest());
}

function parse(value: unknown, harness: HarnessId, head: Head): Request {
  const read = new WireReader(value, "request body");
  const model = read.string("model");
  const tools = read.optionalList("tools")?.map(parseTool);
  const wireMessages = read.requiredList("messages");
  const leading = wireMessages.findIndex((message) => !isSystemPrompt(message));
  const split = leading === -1 ? wireMessages.length : leading;
  const system = split === 0 ? undefined : wireMessages.slice(0, split).map(parseSystemMessage);
  const messages = wireMessages.slice(split).map(parseMessage);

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

function isCallPart(part: Part): part is ToolCallPart | OpaquePart {
  if (part.type === "tool_call") return true;

  return part.type === "opaque" && part.slot === TOOL_CALLS_SLOT;
}

function isContentPart(part: Part): part is ContentPart {
  if (part.type === "text" || part.type === "image") return true;

  return part.type === "opaque" && part.slot === undefined;
}

function unplaceable(part: Part, role: string): Error {
  return new Error(`chat: a ${part.type} part has no place in a ${role} message`);
}

function renderContentPart(part: ContentPart): JsonObject {
  switch (part.type) {
    case "text":
      return wire({ type: "text", text: part.text }, part.extras);
    case "image": {
      const [imageExtras, extras] = splitExtras(part.extras, "image_url");
      const [url, rest] = imageUrl(part.source, imageExtras, "url");
      const image_url = wire({ url }, rest);

      return wire({ type: "image_url", image_url }, extras);
    }
    case "opaque":
      return part.body;
  }
}

function renderContent(parts: readonly ContentPart[]): JsonValue {
  return bareText(parts) ?? parts.map(renderContentPart);
}

function renderToolCall(part: ToolCallPart | OpaquePart): JsonObject {
  if (part.type === "opaque") return part.body;

  if (part.arguments_text !== undefined) throw argumentsTextRefusal("chat", part.id);

  const [fnExtras, extras] = splitExtras(part.extras, "function");
  const [arguments_, fnRest] = argumentsText(part.arguments, fnExtras);
  const fn = wire({ name: part.name, arguments: arguments_ }, fnRest);

  return wire({ id: part.id, type: "function", function: fn }, extras);
}

// Text and opaque content parts and tool calls have their fields; a reasoning part has no chat spelling and is
// left out, as the module header says; an image, which assistant content does not carry, and any other part are
// refused by name rather than dropped.
function renderAssistant(message: Message): JsonObject {
  const contentParts: ContentPart[] = [];
  const calls: JsonObject[] = [];
  for (const part of message.parts) {
    if (part.type === "image") throw unplaceable(part, "assistant");

    if (isContentPart(part)) {
      contentParts.push(part);
      continue;
    }

    if (isCallPart(part)) {
      calls.push(renderToolCall(part));
      continue;
    }

    if (part.type !== "reasoning") throw unplaceable(part, "assistant");
  }

  const content = contentParts.length === 0 ? undefined : renderContent(contentParts);
  const tool_calls = calls.length === 0 ? undefined : calls;

  return wire({ role: "assistant", content, tool_calls }, message.extras);
}

// Each tool result is its own tool message; the runs of content parts around them are user messages in their
// order. A message with no parts is still a message with an empty content list, unless the extras already carry
// its content, as a function message's null does.
function renderUser(message: Message): JsonObject[] {
  const [role, extras] = takeRole(message.extras, message.role);
  const rendered: JsonObject[] = [];
  for (const run of partRuns(message.parts, isContentPart)) {
    if (run.kind === "run") {
      rendered.push(wire({ role, content: renderContent(run.parts) }, extras));
      continue;
    }

    const { part } = run;
    if (part.type !== "tool_result") throw unplaceable(part, role);

    const content = part.parts === undefined ? "" : renderContent(part.parts);
    rendered.push(wire({ role: "tool", tool_call_id: part.call_id, content }, part.extras));
  }

  if (message.parts.length === 0) {
    rendered.push(wire(extras.content === undefined ? { role, content: [] } : { role }, extras));
  }

  return rendered;
}

// A role kept on a system block is written back while it is still one of the system roles; a content list kept on
// it is written back while its texts still read as the block's text, else the text goes as a string.
function renderSystemBlock(block: SystemBlock): JsonObject {
  const [role, rest] = takeRetained(block.extras, "role", isInstructionRole);
  const [content, extras] = takeRetained(rest, "content", (value) =>
    spellsBlockText(value, block.text),
  );

  return wire({ role: role ?? "system", content: content ?? block.text }, extras);
}

function renderTool(tool: Tool): JsonObject {
  if (tool.type === "opaque") return tool.body;

  const [fnExtras, extras] = splitExtras(tool.extras, "function");
  const fn = wire(
    { name: tool.name, description: tool.description, parameters: tool.parameters },
    fnExtras,
  );

  return wire({ type: "function", function: fn }, extras);
}

function renderMessages(request: Request): JsonObject[] | undefined {
  const messages = (request.system ?? []).map(renderSystemBlock);
  for (const message of request.messages ?? []) {
    if (message.role === "assistant") messages.push(renderAssistant(message));
    else messages.push(...renderUser(message));
  }

  if (request.messages === undefined && messages.length === 0) return undefined;

  return messages;
}

// The wire messages as render lays them out: one per system block, one per assistant message with its content
// parts and its calls, and for a user message one per run of content parts and one per tool result; a message
// with no parts is one entry.
function entriesOf(request: Request): WireEntry[] {
  const entries: WireEntry[] = (request.system ?? []).map((_block, block) => ({
    kind: "system",
    block,
  }));
  for (const [message, { role, parts }] of (request.messages ?? []).entries()) {
    if (role === "assistant") {
      const indexed = parts.map((part, index) => ({ part, index }));
      entries.push({
        kind: "message",
        message,
        content: indexed.filter(({ part }) => isContentPart(part)).map(({ index }) => index),
        calls: indexed.filter(({ part }) => isCallPart(part)).map(({ index }) => index),
      });
      continue;
    }

    const groups = partGroups(parts, isContentPart);
    if (groups.length === 0) entries.push({ kind: "message", message, content: [], calls: [] });
    for (const group of groups) {
      const [only] = group;
      if (group.length === 1 && only !== undefined && !isContentPart(only.part)) {
        entries.push({ kind: "result", message, part: only.index });
        continue;
      }

      entries.push({ kind: "message", message, content: group.map((e) => e.index), calls: [] });
    }
  }

  return entries;
}

// A path under `content` reaches the part at that index, and `content` whole the one text part the wire spells
// as a bare string (beside any calls); one under `tool_calls` the call at that index; a content list whole, or
// any other key (the role, a name), is the message's.
function messageSite(
  request: Request,
  entry: MessageEntry,
  field: string | number | undefined,
  inner: string | number | undefined,
): WireSite | undefined {
  const { message, content, calls } = entry;
  if (field === "tool_calls" && typeof inner === "number") {
    return calls[inner] === undefined
      ? undefined
      : { kind: "message", message, part: calls[inner] };
  }
  if (field === "tool_calls") return { kind: "message", message };
  if (field !== "content") return { kind: "message", message };
  if (typeof inner === "number") {
    return content[inner] === undefined
      ? undefined
      : { kind: "message", message, part: content[inner] };
  }

  const parts = request.messages?.[message]?.parts ?? [];
  const bare = bareText(content.flatMap((at) => parts[at] ?? [])) !== undefined;

  return { kind: "message", message, part: bare ? content[0] : undefined };
}

// Every key of a tool message, its content blocks and its call id among them, is the one result it renders; a
// system entry its block. The layout is read once per request.
function sites(request: Request): SiteFinder {
  const entries = entriesOf(request);

  return (keys) => {
    const [top, index, field, inner] = keys;
    if (top !== "messages" || typeof index !== "number") return undefined;

    const entry = entries[index];
    if (entry === undefined) return undefined;
    if (entry.kind === "system") return { kind: "system", block: entry.block };
    if (entry.kind === "result")
      return { kind: "message", message: entry.message, part: entry.part };

    return messageSite(request, entry, field, inner);
  };
}

function render(request: Request): JsonObject {
  ownDialect(request, NAME);
  const { params } = request;

  return wire(
    {
      model: request.model,
      max_completion_tokens: params.max_tokens,
      temperature: params.temperature,
      stream: params.stream,
      reasoning_effort: params.reasoning?.effort,
      tools: request.tools?.map(renderTool),
      messages: renderMessages(request),
    },
    params.extras,
  );
}

function parseUsage(value: unknown): Metrics {
  return parseOpenaiUsage(value, USAGE_KEYS);
}

function renderUsage(metrics: Metrics): JsonObject {
  return renderOpenaiUsage(metrics, USAGE_KEYS);
}

/** The OpenAI Chat Completions dialect. */
export const openaiChat: Dialect<typeof NAME> = {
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
