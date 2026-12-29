// OpenAI Chat Completions, POST /v1/chat/completions. The leading system or developer messages made of text are the
// system prompt, one block each; a tool message is a user message holding one tool result; an assistant message's
// tool_calls are its tool call parts. A neutral reasoning part has no spelling here and is left out of a rendered
// assistant message.
import { isJsonObject, type JsonObject, type JsonValue } from "../shared/json.ts";
import {
  type Dialect,
  type HarnessId,
  type ImagePart,
  type Message,
  type Metrics,
  type OpaquePart,
  type Params,
  type Part,
  type ReasoningParams,
  type Request,
  type Role,
  type SystemBlock,
  type TextPart,
  type Tool,
  type ToolCallPart,
  type ToolResultPart,
  withExtras,
} from "./records.ts";
import {
  argumentsText,
  bareText,
  compact,
  imageSourceFromUrl,
  nestedRest,
  neutralRole,
  parseArguments,
  parseOpenaiUsage,
  partRuns,
  renderOpenaiUsage,
  requiredContent,
  splitExtras,
  takeRetained,
  takeRole,
  type UsageKeys,
  urlFromImageSource,
  WireReader,
  wire,
} from "./util.ts";

const NAME = "openai-chat";
const PATH = "/v1/chat/completions";
const CONTENT_TYPE = "application/json";
const SYSTEM_ROLES = new Set(["system", "developer"]);
const TOOL_CALLS_SLOT = "tool_calls";
const USAGE_KEYS: UsageKeys = {
  input: "prompt_tokens",
  output: "completion_tokens",
  inputDetails: "prompt_tokens_details",
  outputDetails: "completion_tokens_details",
};

type ContentPart = TextPart | ImagePart | OpaquePart;

function parseContentPart(value: JsonValue): ContentPart {
  if (!isJsonObject(value)) throw new Error("content: each part must be an object");

  const read = new WireReader(value, `${String(value.type)} part`);
  if (value.type === "text")
    return withExtras({ type: "text", text: read.string("text") }, read.rest());

  if (value.type !== "image_url") return { type: "opaque", body: value };

  read.skip("type");
  const image = new WireReader(read.object("image_url"), "image_url");
  const source = imageSourceFromUrl(image.string("url"));

  return withExtras({ type: "image", source }, nestedRest(read, "image_url", image));
}

// Assistant content is optional and nullable, text or parts: a null is no text and stays in the extras, and so does
// an empty list, since the message's parts cannot mark one present. An image part has no place in it.
function parseAssistantContent(read: WireReader): readonly ContentPart[] {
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
function parseFunctionContent(read: WireReader): readonly ContentPart[] {
  const content = read.peek("content");
  if (content === undefined) throw new Error("function message: content is required");

  if (content === null) return [];

  return [{ type: "text", text: read.string("content") }];
}

function parseContentFor(
  read: WireReader,
  wireRole: JsonValue | undefined,
  role: Role,
): readonly ContentPart[] {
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
  const arguments_ = parseArguments(call.peek("arguments"), `tool call ${id}`);

  return withExtras(
    { type: "tool_call", id, name, arguments: arguments_ },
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
  if (!isJsonObject(value) || typeof value.role !== "string" || !SYSTEM_ROLES.has(value.role)) {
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

function parse(value: unknown, harness: HarnessId): Request {
  const read = new WireReader(value, "request body");
  const model = read.string("model");
  const tools = read.optionalList("tools")?.map(parseTool);
  const wireMessages = read.requiredList("messages");
  const leading = wireMessages.findIndex((message) => !isSystemPrompt(message));
  const split = leading === -1 ? wireMessages.length : leading;
  const system = split === 0 ? undefined : wireMessages.slice(0, split).map(parseSystemMessage);
  const messages = wireMessages.slice(split).map(parseMessage);

  return compact({ harness, model, system, tools, messages, params: parseParams(read) });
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
      const image_url = wire({ url: urlFromImageSource(part.source) }, imageExtras);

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
  const [role, rest] = takeRetained(
    block.extras,
    "role",
    (value) => typeof value === "string" && SYSTEM_ROLES.has(value),
  );
  const [content, extras] = takeRetained(
    rest,
    "content",
    (value) => Array.isArray(value) && contentText(value) === block.text,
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

function render(request: Request): JsonObject {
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
  path: PATH,
  contentType: CONTENT_TYPE,
  parse,
  render,
  parseUsage,
  renderUsage,
};
