// Anthropic Messages, POST /v1/messages. Content blocks map one to one onto neutral parts; `cache_control` and every
// other key the neutral form lacks ride in extras, so a rendered body differs from the parsed one only in key order.
import {
  type Dialect,
  type Harness,
  type ImagePart,
  type ImageSource,
  type JsonObject,
  type JsonValue,
  type Message,
  type Metrics,
  type OpaquePart,
  type Params,
  type Part,
  type ReasoningParams,
  type Request,
  type ResultPart,
  type SystemBlock,
  type TextPart,
  type Tool,
  type ToolCallPart,
  type ToolResultPart,
  withExtras,
} from "../records.ts";
import {
  bareText,
  compact,
  hasExtras,
  isObject,
  neutralRole,
  optionalContent,
  requiredContent,
  takeRole,
  WireReader,
  wire,
} from "./util.ts";

const PATH = "/v1/messages";
const CONTENT_TYPE = "application/json";
const BASE64_SOURCE_KEYS = "data,media_type,type";
const URL_SOURCE_KEYS = "type,url";

function parseText(block: JsonObject): TextPart {
  const read = new WireReader(block, "text block");

  return withExtras({ type: "text", text: read.string("text") }, read.rest());
}

// A source with keys beyond its own shape is carried whole rather than reshaped with some of them lost.
function parseImage(block: JsonObject): ImagePart | OpaquePart {
  const read = new WireReader(block, "image block");
  const source = read.object("source");
  const keys = Object.keys(source).sort().join(",");
  read.skip("type");

  if (source.type === "base64" && keys === BASE64_SOURCE_KEYS) {
    const inner = new WireReader(source, "image source");
    const media_type = inner.string("media_type");
    const data = inner.string("data");

    return withExtras({ type: "image", source: { kind: "base64", media_type, data } }, read.rest());
  }

  if (source.type === "url" && keys === URL_SOURCE_KEYS) {
    const url = new WireReader(source, "image source").string("url");

    return withExtras({ type: "image", source: { kind: "url", url } }, read.rest());
  }

  return { type: "opaque", body: block };
}

function parseResultPart(value: JsonValue): ResultPart {
  if (!isObject(value)) throw new Error("tool_result content: each block must be an object");

  if (value.type === "text") return parseText(value);

  if (value.type === "image") return parseImage(value);

  return { type: "opaque", body: value };
}

function parseToolResult(block: JsonObject): ToolResultPart {
  const read = new WireReader(block, "tool_result block");
  read.skip("type");
  const call_id = read.string("tool_use_id");
  const parts = optionalContent(read, "content", parseResultPart);
  const is_error = read.optionalBoolean("is_error");

  return withExtras(compact({ type: "tool_result", call_id, parts, is_error }), read.rest());
}

function parseToolCall(block: JsonObject): ToolCallPart {
  const read = new WireReader(block, "tool_use block");
  read.skip("type");
  const id = read.string("id");
  const name = read.string("name");
  const arguments_ = read.object("input");

  return withExtras({ type: "tool_call", id, name, arguments: arguments_ }, read.rest());
}

function parsePart(value: JsonValue): Part {
  if (!isObject(value)) throw new Error("content: each block must be an object");

  switch (value.type) {
    case "text":
      return parseText(value);
    case "image":
      return parseImage(value);
    case "tool_use":
      return parseToolCall(value);
    case "tool_result":
      return parseToolResult(value);
    case "thinking": {
      const read = new WireReader(value, "thinking block");
      read.skip("type");
      const text = read.string("thinking");
      const signature = read.optionalString("signature");

      return withExtras(compact({ type: "reasoning", text, signature }), read.rest());
    }
    default:
      return { type: "opaque", body: value };
  }
}

function parseMessage(value: JsonValue): Message {
  const read = new WireReader(value, "message");
  const role = neutralRole(read);
  const parts = requiredContent(read, "content", parsePart);

  return withExtras({ role, parts }, read.rest());
}

function parseSystemBlock(value: JsonValue): SystemBlock {
  if (!isObject(value) || value.type !== "text") {
    throw new Error("system: each block must be a text block");
  }

  const read = new WireReader(value, "system block");

  return withExtras({ text: read.string("text") }, read.rest());
}

function parseSystem(read: WireReader): readonly SystemBlock[] | undefined {
  if (typeof read.peek("system") === "string") return [{ text: read.string("system") }];

  return read.optionalList("system")?.map(parseSystemBlock);
}

// A tool without an input schema is one of the provider's own (a server or built-in tool), carried whole.
function parseTool(value: JsonValue): Tool {
  if (!isObject(value)) throw new Error("tools: each tool must be an object");

  if (value.input_schema === undefined) return { type: "opaque", body: value };

  const read = new WireReader(value, "tool");
  const name = read.string("name");
  const description = read.optionalString("description");
  const parameters = read.object("input_schema");

  return withExtras(compact({ type: "function", name, description, parameters }), read.rest());
}

// `thinking: {type: "enabled", budget_tokens}` is the one shape with a neutral field, and its budget is a required
// number; any other shape stays whole in the extras, and render writes the enabled type only beside a budget.
function parseThinking(value: JsonObject | undefined): ReasoningParams | undefined {
  if (value === undefined) return undefined;

  const read = new WireReader(value, "thinking");
  if (value.type !== "enabled") return withExtras({}, read.rest());

  read.skip("type");

  return withExtras({ budget_tokens: read.number("budget_tokens") }, read.rest());
}

function parseParams(read: WireReader): Params {
  const max_tokens = read.number("max_tokens");
  const temperature = read.optionalNumber("temperature");
  const stream = read.optionalBoolean("stream");
  const reasoning = parseThinking(read.optionalObject("thinking"));

  return withExtras(compact({ max_tokens, temperature, stream, reasoning }), read.rest());
}

function parse(value: unknown, harness: Harness): Request {
  const read = new WireReader(value, "request body");
  const model = read.string("model");
  const system = parseSystem(read);
  const tools = read.optionalList("tools")?.map(parseTool);
  const messages = read.requiredList("messages").map(parseMessage);

  return compact({ harness, model, system, tools, messages, params: parseParams(read) });
}

function renderText(part: TextPart): JsonObject {
  return wire({ type: "text", text: part.text }, part.extras);
}

function renderImageSource(source: ImageSource): JsonObject {
  if (source.kind === "url") return { type: "url", url: source.url };

  return { type: "base64", media_type: source.media_type, data: source.data };
}

function renderImage(part: ImagePart): JsonObject {
  return wire({ type: "image", source: renderImageSource(part.source) }, part.extras);
}

function renderResultPart(part: ResultPart): JsonObject {
  if (part.type === "text") return renderText(part);

  if (part.type === "image") return renderImage(part);

  return part.body;
}

function renderResultContent(parts: readonly ResultPart[] | undefined): JsonValue | undefined {
  if (parts === undefined) return undefined;

  return bareText(parts) ?? parts.map(renderResultPart);
}

function renderPart(part: Part): JsonObject {
  switch (part.type) {
    case "text":
      return renderText(part);
    case "image":
      return renderImage(part);
    case "tool_call":
      return wire(
        { type: "tool_use", id: part.id, name: part.name, input: part.arguments },
        part.extras,
      );
    case "tool_result":
      return wire(
        {
          type: "tool_result",
          tool_use_id: part.call_id,
          content: renderResultContent(part.parts),
          is_error: part.is_error,
        },
        part.extras,
      );
    case "reasoning":
      return wire(
        { type: "thinking", thinking: part.text, signature: part.signature },
        part.extras,
      );
    case "opaque":
      return part.body;
  }
}

function renderMessage(message: Message): JsonObject {
  const [role, extras] = takeRole(message.extras, message.role);
  const content = bareText(message.parts) ?? message.parts.map(renderPart);

  return wire({ role, content }, extras);
}

function renderSystem(system: readonly SystemBlock[] | undefined): JsonValue | undefined {
  if (system === undefined) return undefined;

  const [only] = system;
  if (system.length === 1 && only !== undefined && !hasExtras(only)) return only.text;

  return system.map((block) => wire({ type: "text", text: block.text }, block.extras));
}

function renderTool(tool: Tool): JsonObject {
  if (tool.type === "opaque") return tool.body;

  return wire(
    { name: tool.name, description: tool.description, input_schema: tool.parameters },
    tool.extras,
  );
}

function renderThinking(reasoning: ReasoningParams | undefined): JsonObject | undefined {
  if (reasoning === undefined) return undefined;

  const type = reasoning.budget_tokens === undefined ? undefined : "enabled";

  return wire({ type, budget_tokens: reasoning.budget_tokens }, reasoning.extras);
}

function render(request: Request): JsonObject {
  const { params } = request;

  return wire(
    {
      model: request.model,
      max_tokens: params.max_tokens,
      temperature: params.temperature,
      stream: params.stream,
      thinking: renderThinking(params.reasoning),
      system: renderSystem(request.system),
      tools: request.tools?.map(renderTool),
      messages: request.messages?.map(renderMessage),
    },
    params.extras,
  );
}

// The provider's input_tokens count only the uncached part; the neutral input count is the whole prompt.
function parseUsage(value: unknown): Metrics {
  const read = new WireReader(value, "usage");
  const cache_read_tokens = read.optionalNumber("cache_read_input_tokens") ?? 0;
  const cache_write_tokens = read.optionalNumber("cache_creation_input_tokens") ?? 0;
  const output = new WireReader(read.optionalObject("output_tokens_details") ?? {}, "usage");

  return {
    input_tokens: read.number("input_tokens") + cache_read_tokens + cache_write_tokens,
    output_tokens: read.number("output_tokens"),
    cache_read_tokens,
    cache_write_tokens,
    reasoning_tokens: output.optionalNumber("thinking_tokens") ?? 0,
  };
}

// Usage renders in the provider's full shape: Metrics carries no extras to reproduce a sparser one.
function renderUsage(metrics: Metrics): JsonObject {
  const cached = metrics.cache_read_tokens + metrics.cache_write_tokens;
  if (cached > metrics.input_tokens) {
    throw new Error("usage: input_tokens must cover the cache read and cache write counts");
  }

  return {
    input_tokens: metrics.input_tokens - cached,
    output_tokens: metrics.output_tokens,
    cache_creation_input_tokens: metrics.cache_write_tokens,
    cache_read_input_tokens: metrics.cache_read_tokens,
    output_tokens_details: { thinking_tokens: metrics.reasoning_tokens },
  };
}

/** The Anthropic Messages dialect. */
export const anthropic: Dialect = {
  path: PATH,
  contentType: CONTENT_TYPE,
  parse,
  render,
  parseUsage,
  renderUsage,
};
